"""Train an adapter for typed Apeir plans from the reviewed training bundle."""

import argparse
from collections import Counter
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import re
import shutil
import sys
import time
import unicodedata


MODELS = {
    'qwen25-1.5b': ('Qwen/Qwen2.5-1.5B-Instruct', '989aa7980e4cf806f80c7fef2b1adb7bc71aa306'),
    'qwen25-0.5b': ('Qwen/Qwen2.5-0.5B-Instruct', '7ae557604adf67be50417f59c2c2f167def9a775'),
}
MODEL_FILES = ('config.json', 'generation_config.json', 'model.safetensors',
               'tokenizer.json', 'tokenizer_config.json', 'LICENSE')
PLAN = re.compile(r'(?:U|K|F[oabrusx]|W[a-z_0-9]{12}(?:;[a-z_0-9]{12}){0,3})\Z')
PROMPT = (
    'あなたは文化祭の人数管理アプリの計画器。最後の依頼の対象・区分・日付・禁止・条件を保持し、'
    '前の発話は参照や訂正に使う。コードを1行だけ返す。実行権限は実行器が別に判断する。\n'
    'U=不明・対象外・取消、K=アプリ仕様、Fに続くo/a/b/r/u/s/x=在室/率/バッチ/残件/時刻誤差/滞在面積/率差。\n'
    'Wの後は次の12文字。目的(c通過 o在室 d滞在 a未同期 i整合 h診断 r復旧 x比較)、'
    '対象(i入口 o出口 b全体)、運用(c現行 t試験 l本番)、日(c現行 t今日 y昨日 p前回)、'
    '指示(r参照 f変更禁止 w操作要求)、比較日(_/t/y/p)、操作(_なし s同期 vカメラ e認識)、'
    '条件(_なし p未同期 n未同期なし f異常 g正常 d減少)、条件の対象・運用・日、依存番号(_か0始まりの番号)。'
    '複数手順は;で区切る。条件対象が不要な場合は_を入れる。\n'
    '今日の出口の通過回数を教えて → Wcoctr_______\n'
)
CHECKPOINT_FILES = ('adapter_config.json', 'adapter_model.safetensors', 'optimizer.pt',
                    'scheduler.pt', 'trainer_state.json', 'rng_state.pth')


def file_hash(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def save_json(path, value):
    tmp = path.with_suffix('.tmp')
    with tmp.open('w', encoding='utf-8') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())
    tmp.replace(path)


def normalized(text):
    return ''.join(unicodedata.normalize('NFKC', text).split()).rstrip('。!?！？')


def read_bundle(directory):
    manifest = json.loads((directory/'manifest.json').read_text(encoding='utf-8'))
    if set(manifest['datasets']) != {'train', 'dev'}:
        raise ValueError('The bundle must contain only training and development partitions')
    splits = {}
    all_ids = set()
    terminal = set()
    for split in ('train', 'dev'):
        info = manifest['datasets'][split]
        path = directory/f'{split}.jsonl'
        if info['file'] != path.name or file_hash(path) != info['sha256']:
            raise ValueError(f'{split}: data digest mismatch')
        rows = []
        keys = set()
        with path.open(encoding='utf-8') as stream:
            for line_number, line in enumerate(stream, 1):
                row = json.loads(line)
                if set(row) != {'id', 'history', 'text', 'target', 'source', 'family'} or not all(
                    isinstance(row[key], str) and row[key].strip()
                    for key in ('id', 'text', 'target', 'source', 'family')
                ) or not isinstance(row['history'], list) or not all(
                    isinstance(turn, str) and turn.strip() for turn in row['history']
                ) or not PLAN.fullmatch(row['target']):
                    raise ValueError(f'{split}:{line_number}: invalid training row')
                key = tuple(map(normalized, (*row['history'], row['text'])))
                if any(not turn for turn in key) or row['id'] in all_ids or key in keys or key[-1] in terminal:
                    raise ValueError(f'{split}:{line_number}: duplicate id/transcript or training/development overlap')
                all_ids.add(row['id'])
                keys.add(key)
                rows.append(row)
        terminal.update(key[-1] for key in keys)
        if len(rows) != info['rows'] or not rows:
            raise ValueError(f'{split}: incorrect dataset count')
        splits[split] = rows
    return manifest, splits


def messages(row):
    past = ''.join(f'前: {turn}\n' for turn in row.get('history', [])[-4:])
    return [{'role': 'system', 'content': PROMPT},
            {'role': 'user', 'content': f'{past}依頼: {row["text"]}'}]


def encode_split(rows, tokenizer, max_length):
    result = []
    excluded = Counter()
    for row in rows:
        prompt = tokenizer.apply_chat_template(messages(row), tokenize=False, add_generation_prompt=True)
        prefix = tokenizer.encode(prompt, add_special_tokens=False)
        target = tokenizer.encode(row['target'], add_special_tokens=False) + [tokenizer.eos_token_id]
        if len(prefix) + len(target) > max_length:
            excluded[row['family']] += 1
            continue
        result.append({'input_ids': prefix + target, 'labels': [-100]*len(prefix) + target})
    if not result:
        raise ValueError('All examples exceed the configured token limit')
    return result, dict(excluded)


def checkpoint_state(directory):
    marker = json.loads((directory/'resume-complete.json').read_text(encoding='utf-8'))
    files = marker['files_sha256']
    if not set(CHECKPOINT_FILES) <= files.keys() or set(files) - {*CHECKPOINT_FILES, 'scaler.pt'}:
        raise ValueError('Unexpected checkpoint file manifest')
    if marker['step'] != int(directory.name.rsplit('-', 1)[1]) or any(
        file_hash(directory/name) != digest for name, digest in files.items()
    ):
        raise ValueError('Incomplete or corrupt checkpoint')
    return marker['step']


def resume_path(directory):
    candidates = sorted((path for path in directory.glob('checkpoint-*') if path.is_dir()
                         and path.name.rsplit('-', 1)[1].isdigit()),
                        key=lambda path: int(path.name.rsplit('-', 1)[1]), reverse=True)
    for path in candidates:
        try:
            checkpoint_state(path)
            return path
        except (OSError, KeyError, ValueError):
            print(f'Ignoring incomplete checkpoint {path.name}', flush=True)
    raise ValueError('No complete checkpoint exists in this output directory')


def mark_checkpoint(path, step):
    names = [*CHECKPOINT_FILES, *(['scaler.pt'] if (path/'scaler.pt').is_file() else [])]
    save_json(path/'resume-complete.json', {
        'step': step, 'files_sha256': {name: file_hash(path/name) for name in names},
    })


def configure_gpu(torch):
    if not torch.cuda.is_available():
        raise RuntimeError('CUDA is unavailable. Select a GPU runtime and reconnect before training.')
    torch.cuda.set_device(0)
    name = torch.cuda.get_device_name(0)
    free, total = torch.cuda.mem_get_info(0)
    if free < 8 * 1024**3:
        raise RuntimeError('At least 8 GiB of free GPU memory is required by this configuration.')
    use_bf16 = torch.cuda.is_bf16_supported(including_emulation=False)
    dtype = torch.bfloat16 if use_bf16 else torch.float16
    smoke = torch.ones((32, 32), device='cuda:0', dtype=dtype)
    if (smoke @ smoke)[0, 0].item() != 32:
        raise RuntimeError('CUDA matrix multiplication self-check failed')
    return dtype, {'name': name, 'vram_bytes': total, 'free_vram_bytes': free,
                   'cuda': torch.version.cuda, 'compute_dtype': str(dtype)}


def fit(args, manifest, splits):
    os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
    os.environ['TOKENIZERS_PARALLELISM'] = 'false'
    os.environ['CUDA_VISIBLE_DEVICES'] = os.environ.get('CUDA_VISIBLE_DEVICES', '0').split(',', 1)[0]
    import torch

    dtype, device = configure_gpu(torch)
    from huggingface_hub import snapshot_download
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import (AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig,
                              Trainer, TrainerCallback, TrainingArguments, set_seed)

    set_seed(args.seed)
    repo, revision = MODELS[args.model]
    model_dir = Path(snapshot_download(repo, revision=revision, allow_patterns=list(MODEL_FILES), token=False))
    signature = {
        'dataset_sha256': {split: item['sha256'] for split, item in manifest['datasets'].items()},
        'bundle_manifest_sha256': file_hash(args.data_dir/'manifest.json'),
        'trainer_sha256': file_hash(Path(__file__)),
        'upstream': {'repo': repo, 'revision': revision,
                     'sha256': {filename: file_hash(model_dir/filename) for filename in MODEL_FILES}},
        'software': {pkg: importlib.metadata.version(pkg) for pkg in
                     ('torch', 'transformers', 'peft', 'accelerate', 'bitsandbytes')},
        'device': {key: device[key] for key in ('cuda', 'compute_dtype')},
        'training': {'seed': args.seed, 'max_length': args.max_length, 'learning_rate': 0.00015,
                     'scheduler': 'constant_with_warmup', 'warmup_steps': 20, 'micro_batch': 1,
                     'accumulation': 8, 'rank': 16, 'alpha': 32, 'dropout': 0.05,
                     'layers': ['q_proj', 'k_proj', 'v_proj', 'o_proj', 'up_proj', 'down_proj', 'gate_proj']},
    }
    folder = args.output_dir
    folder.mkdir(parents=True, exist_ok=True)
    state_file = folder/'run-manifest.json'
    last = None
    if args.resume:
        if json.loads(state_file.read_text(encoding='utf-8')) != signature:
            raise ValueError('Model, data, software, GPU or training settings differ from the recorded run')
        last = resume_path(folder)
        step = checkpoint_state(last)
        if args.steps <= step:
            print(f'Target already reached by {last.name}', flush=True)
            return
    else:
        if any(folder.iterdir()):
            raise ValueError('Use an empty run directory, or explicitly resume a complete checkpoint')
        if shutil.disk_usage(folder).free < 2 * 1024**3:
            raise RuntimeError('At least 2 GiB of persistent space is required for checkpoints')
        save_json(state_file, signature)

    tokenizer = AutoTokenizer.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False)
    data = {name: encode_split(rows, tokenizer, args.max_length) for name, rows in splits.items()}
    quant = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type='nf4',
                               bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=dtype)
    model = AutoModelForCausalLM.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False,
        quantization_config=quant, device_map={'': 0}, dtype=dtype, attn_implementation='sdpa')
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(model, gradient_checkpointing_kwargs={'use_reentrant': False})
    hyper = signature['training']
    model = get_peft_model(model, LoraConfig(task_type='CAUSAL_LM', r=hyper['rank'], lora_alpha=hyper['alpha'],
                          lora_dropout=hyper['dropout'], target_modules=hyper['layers'], bias='none'))

    def collate(rows):
        width = max(len(row['input_ids']) for row in rows)
        width = (width + 7)//8*8
        result = {'input_ids': [], 'attention_mask': [], 'labels': []}
        for row in rows:
            n = len(row['input_ids'])
            missing = width - n
            result['input_ids'].append(row['input_ids'] + [tokenizer.pad_token_id]*missing)
            result['attention_mask'].append([1]*n + [0]*missing)
            result['labels'].append(row['labels'] + [-100]*missing)
        return {key: torch.tensor(values, dtype=torch.long) for key, values in result.items()}

    class CheckpointMarker(TrainerCallback):
        def on_step_end(self, args, state, control, **kwargs):
            if state.global_step == state.max_steps:
                control.should_save = True
            return control

        def on_save(self, args, state, control, **kwargs):
            path = folder/f'checkpoint-{state.global_step}'
            mark_checkpoint(path, state.global_step)
            return control

    config = TrainingArguments(output_dir=str(folder), max_steps=args.steps,
        per_device_train_batch_size=hyper['micro_batch'], per_device_eval_batch_size=hyper['micro_batch'],
        gradient_accumulation_steps=hyper['accumulation'], gradient_checkpointing=True,
        gradient_checkpointing_kwargs={'use_reentrant': False}, learning_rate=hyper['learning_rate'],
        lr_scheduler_type=hyper['scheduler'], warmup_steps=hyper['warmup_steps'], max_grad_norm=1.0,
        optim='paged_adamw_8bit', fp16=dtype == torch.float16, bf16=dtype == torch.bfloat16,
        eval_strategy='steps', eval_steps=50, prediction_loss_only=True,
        save_strategy='steps', save_steps=args.save_steps, logging_steps=10,
        seed=args.seed, data_seed=args.seed, report_to=[], dataloader_num_workers=0,
        remove_unused_columns=False, label_names=['labels'])
    trainer = Trainer(model=model, processing_class=tokenizer, args=config, data_collator=collate,
        train_dataset=data['train'][0], eval_dataset=data['dev'][0], callbacks=[CheckpointMarker()])
    began = time.monotonic()
    result = trainer.train(resume_from_checkpoint=str(last) if last else None)
    final = resume_path(folder)
    save_json(folder/'training-report.json', {
        'previous_checkpoint': last.name if last else None, 'latest_checkpoint': final.name,
        'parameters': model.get_nb_trainable_parameters(), 'device': device,
        'tokenized_rows': {name: len(rows[0]) for name, rows in data.items()},
        'length_exclusions_by_family': {name: rows[1] for name, rows in data.items()},
        'seconds': round(time.monotonic() - began, 3), 'train_metrics': result.metrics,
        'log_history': trainer.state.log_history,
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-dir', required=True, type=Path)
    parser.add_argument('--output-dir', type=Path)
    parser.add_argument('--model', choices=MODELS, default='qwen25-1.5b')
    parser.add_argument('--steps', type=int, default=300)
    parser.add_argument('--save-steps', type=int, default=25)
    parser.add_argument('--seed', type=int, default=95)
    parser.add_argument('--max-length', type=int, default=512)
    parser.add_argument('--resume', action='store_true')
    parser.add_argument('--validate-only', action='store_true')
    args = parser.parse_args()
    if not args.validate_only and not args.output_dir:
        parser.error('--output-dir is required for training')
    if min(args.steps, args.save_steps, args.max_length) < 1 or args.max_length % 8:
        parser.error('Step counts must be positive and --max-length must be a multiple of 8')
    manifest, data = read_bundle(args.data_dir)
    if args.validate_only:
        print(json.dumps({name: len(rows) for name, rows in data.items()}))
        return
    if os.environ.get('WORLD_SIZE', '1') != '1':
        sys.exit('This configuration requires a single training process and one GPU.')
    fit(args, manifest, data)


if __name__ == '__main__':
    main()
