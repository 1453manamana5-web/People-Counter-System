"""Freeze and compare a local Qwen base and a trained Apeir QLoRA adapter."""

import argparse
from contextlib import contextmanager
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
from zipfile import ZipFile, is_zipfile

from train_qlora import MODEL_FILES, MODELS, file_hash, messages, normalized, read_bundle, save_json

HERE = Path(__file__).resolve().parent
APEIR = HERE.parent
ROOT = APEIR.parents[1]
ADAPTER_FILES = ('adapter_config.json', 'adapter_model.safetensors', 'trainer_state.json')
DIGEST = re.compile(r'[0-9a-f]{64}\Z')
CHECKPOINT = re.compile(r'checkpoint-([1-9][0-9]*)\Z')
RURI_FILES = ('tokenizer.json', 'onnx/model_quantized.onnx')
MAX_NEW_TOKENS = 64
LABELS = ('qwen-base', 'qwen-qlora')


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def pick_checkpoint(candidates, step):
    matches = [(int(m[1]), name) for name in candidates if (m := CHECKPOINT.fullmatch(name))
               and (step is None or step == int(m[1]))]
    if not matches:
        raise ValueError('No matching checkpoint with complete adapter files')
    return max(matches)


@contextmanager
def adapter_paths(source, step=None):
    """Accept an unpacked run/checkpoint or an exported notebook ZIP."""
    if source.is_dir():
        if CHECKPOINT.fullmatch(source.name):
            picked, _ = pick_checkpoint([source.name], step)
            yield source.parent/'run-manifest.json', source, picked
        else:
            picked, name = pick_checkpoint([
                path.name for path in source.iterdir() if path.is_dir()
                and all((path/file).is_file() for file in ADAPTER_FILES)
            ], step)
            yield source/'run-manifest.json', source/name, picked
        return
    if not source.is_file() or not is_zipfile(source):
        raise ValueError('Adapter must be a local notebook ZIP or run directory')
    with ZipFile(source) as archive, tempfile.TemporaryDirectory(prefix='apeir-adapter-') as temporary:
        infos = archive.infolist()
        if len({info.filename for info in infos}) != len(infos):
            raise ValueError('Duplicate notebook export ZIP entries')
        names = set(archive.namelist())
        checkpoints = {name.split('/')[0] for name in names if '/' in name}
        picked, checkpoint = pick_checkpoint([
            name for name in checkpoints if all(f'{name}/{file}' in names for file in ADAPTER_FILES)
        ], step)
        root = Path(temporary)
        (root/checkpoint).mkdir()
        files = ['run-manifest.json', *(f'{checkpoint}/{name}' for name in ADAPTER_FILES)]
        resume = f'{checkpoint}/resume-complete.json'
        if resume in names:
            files.append(resume)
        for name in files:
            info = archive.getinfo(name)
            maximum = 512 * 1024**2 if name.endswith('.safetensors') else 16 * 1024**2
            if info.is_dir() or info.file_size <= 0 or info.file_size > maximum:
                raise ValueError(f'Invalid notebook export entry size: {name}')
            with archive.open(info) as stream, (root/name).open('xb') as target:
                shutil.copyfileobj(stream, target)
        yield root/'run-manifest.json', root/checkpoint, picked


def signed_files(folder, filenames):
    paths = {name: folder/name for name in filenames}
    if any(not path.is_file() for path in paths.values()):
        raise ValueError(f'Missing local files in {folder}: ' + ', '.join(
            name for name, path in paths.items() if not path.is_file()))
    return {name: file_hash(path) for name, path in paths.items()}


def validate_weights(path, config, hyper):
    from safetensors import safe_open

    hidden, intermediate = config['hidden_size'], config['intermediate_size']
    head_size = config.get('head_dim', hidden // config['num_attention_heads'])
    attention = head_size * config['num_attention_heads']
    kv = head_size * config['num_key_value_heads']
    dimensions = {'q_proj': ('self_attn', hidden, attention),
                  'k_proj': ('self_attn', hidden, kv), 'v_proj': ('self_attn', hidden, kv),
                  'o_proj': ('self_attn', attention, hidden),
                  'up_proj': ('mlp', hidden, intermediate), 'down_proj': ('mlp', intermediate, hidden),
                  'gate_proj': ('mlp', hidden, intermediate)}
    expected = {}
    rank = hyper['rank']
    for i in range(config['num_hidden_layers']):
        for module in hyper['layers']:
            group, n_in, n_out = dimensions[module]
            prefix = f'base_model.model.model.layers.{i}.{group}.{module}.lora_'
            expected[prefix+'A.weight'] = [rank, n_in]
            expected[prefix+'B.weight'] = [n_out, rank]
    with safe_open(str(path), framework='pt', device='cpu') as weights:
        if not expected or set(weights.keys()) != set(expected):
            raise ValueError('Unexpected LoRA safetensors parameter names')
        for key, shape in expected.items():
            value = weights.get_slice(key)
            if value.get_shape() != shape or value.get_dtype() not in ('F16', 'BF16', 'F32'):
                raise ValueError(f'Unexpected LoRA tensor shape or dtype: {key}')


def adapter_signature(args, manifest_path, checkpoint, step, bundle):
    manifest = read_json(manifest_path)
    if manifest['trainer_sha256'] != file_hash(HERE/'train_qlora.py'):
        raise ValueError('Training manifest was produced by a different trainer revision')
    if (manifest['bundle_manifest_sha256'] != file_hash(args.data_dir/'manifest.json')
            or manifest['dataset_sha256'] != {name: part['sha256'] for name, part in bundle['datasets'].items()}):
        raise ValueError('Training/development inputs differ from the training manifest')
    upstream = manifest['upstream']
    if (upstream['repo'], upstream['revision']) != MODELS[args.model]:
        raise ValueError('Wrong pinned Qwen repository or revision in training manifest')
    model_hashes = signed_files(args.base, MODEL_FILES)
    if upstream['sha256'] != model_hashes:
        raise ValueError('Local upstream model differs from the training manifest')

    config = read_json(args.base/'config.json')
    if config.get('model_type') != 'qwen2' or config.get('architectures') != ['Qwen2ForCausalLM'] or config.get('auto_map'):
        raise ValueError('This evaluator only loads the native Qwen2 causal model')
    files = signed_files(checkpoint, ADAPTER_FILES)
    marker_file = checkpoint/'resume-complete.json'
    if marker_file.is_file():
        marker = read_json(marker_file)
        if marker['step'] != step or any(marker['files_sha256'].get(name) != sha for name, sha in files.items()):
            raise ValueError('Adapter files do not match the checkpoint completion marker')
    state = read_json(checkpoint/'trainer_state.json')
    if type(state.get('global_step')) is not int or state['global_step'] != step:
        raise ValueError('Checkpoint name and recorded training step differ')
    hyper = manifest['training']
    expected_layers = {'q_proj', 'k_proj', 'v_proj', 'o_proj', 'up_proj', 'down_proj', 'gate_proj'}
    if (hyper['rank'], hyper['alpha'], hyper['dropout']) != (16, 32, 0.05) or set(hyper['layers']) != expected_layers:
        raise ValueError('Unexpected trainer LoRA settings')
    adapter = read_json(checkpoint/'adapter_config.json')
    base_name = adapter.get('base_model_name_or_path')
    if (not isinstance(base_name, str)
            or not (base_name == upstream['repo'] or Path(base_name).name == upstream['revision'])
            or adapter.get('revision') not in (None, upstream['revision'])):
        raise ValueError('The adapter does not name the pinned upstream base')
    if (adapter.get('peft_type') != 'LORA' or adapter.get('task_type') != 'CAUSAL_LM'
            or adapter.get('bias') != 'none' or adapter.get('r') != hyper['rank']
            or adapter.get('lora_alpha') != hyper['alpha'] or adapter.get('lora_dropout') != hyper['dropout']
            or set(adapter.get('target_modules') or ()) != expected_layers
            or any(adapter.get(key) for key in ('auto_mapping', 'modules_to_save', 'rank_pattern',
                'alpha_pattern', 'use_dora', 'use_rslora', 'lora_bias', 'target_parameters',
                'layers_to_transform', 'layers_pattern', 'layer_replication', 'trainable_token_indices',
                'megatron_config', 'use_qalora', 'alora_invocation_tokens', 'arrow_config',
                'fan_in_fan_out', 'exclude_modules'))):
        raise ValueError('Adapter metadata does not match the supported LoRA configuration')
    validate_weights(checkpoint/'adapter_model.safetensors', config, hyper)
    return {'base_files': model_hashes, 'run_manifest': file_hash(manifest_path),
            'adapter_files': files, 'checkpoint_step': step}


def libraries():
    return {name: importlib.metadata.version(name) for name in
            ('torch', 'transformers', 'peft', 'accelerate', 'safetensors', 'numpy', 'onnxruntime', 'tokenizers')}


def setup_imports():
    for name in ('core_evolution', 'autonomous', 'unification', 'breakthrough70', 'breakthrough',
                 'composition', 'japanese', 'reasoning_engine', 'intelligence', 'continual', 'causal'):
        sys.path.append(str(APEIR/name))


def freeze_signature(args, manifest, checkpoint, step, bundle):
    from benchmark import SOURCES as BENCHMARK_SOURCES
    from study import SOURCES as STUDY_SOURCES

    sources = set((*BENCHMARK_SOURCES, *STUDY_SOURCES, Path(__file__).resolve(), HERE/'train_qlora.py',
                   APEIR/'unification/source_additions.json', APEIR/'unification/plan_examples.json',
                   APEIR/'breakthrough95/train-paraphrases.tsv', APEIR/'breakthrough/semantic.py',
                   APEIR/'breakthrough/contract.py'))
    software = libraries()
    if args.precision == 'nf4':
        software['bitsandbytes'] = importlib.metadata.version('bitsandbytes')
    return {
        'schema': 'apeir-qlora-evaluation-v1',
        'model': args.model,
        'files': adapter_signature(args, manifest, checkpoint, step, bundle),
        'ruri_files': signed_files(args.ruri_assets, RURI_FILES),
        'sources': {str(path.relative_to(ROOT)): file_hash(path) for path in sorted(sources)},
        'software': {**software, 'python': platform.python_version(),
                     'node': subprocess.check_output(['node', '--version'], text=True).strip()},
        'inference': {'batch_size': args.batch_size, 'threads': args.threads,
                      'device': args.device, 'precision': args.precision, 'max_new_tokens': MAX_NEW_TOKENS,
                      'do_sample': False, 'num_beams': 1, **hardware(args)},
        'compare_legacy': args.compare_legacy,
    }


def generate(model, tokenizer, prompts, args):
    import torch
    from transformers import GenerationConfig

    config = GenerationConfig(max_new_tokens=MAX_NEW_TOKENS, do_sample=False, num_beams=1,
                              pad_token_id=tokenizer.pad_token_id, eos_token_id=tokenizer.eos_token_id,
                              bos_token_id=tokenizer.bos_token_id,
                              use_cache=True)
    output = []
    model.eval()
    with torch.inference_mode():
        for start in range(0, len(prompts), args.batch_size):
            enc = tokenizer(prompts[start:start+args.batch_size], return_tensors='pt',
                            padding=True, add_special_tokens=False, return_token_type_ids=False).to(args.device)
            start_token = enc.input_ids.shape[1]
            tokens = model.generate(**enc, generation_config=config, use_model_defaults=False)
            output.extend(tokenizer.batch_decode(tokens[:, start_token:], skip_special_tokens=True))
    return output


def hardware(args):
    import torch

    if args.device == 'cuda':
        if not torch.cuda.is_available():
            raise RuntimeError('The requested evaluation uses CUDA, but CUDA is unavailable')
        use_bf16 = torch.cuda.is_bf16_supported(including_emulation=False)
        return {'accelerator': torch.cuda.get_device_name(0), 'cuda': torch.version.cuda,
                'compute_dtype': ('bf16' if use_bf16 else 'fp16') if args.precision == 'nf4' else args.precision}
    return {'accelerator': platform.machine(), 'compute_dtype': args.precision}


def compare_models(args, checkpoint, requests):
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

    torch.set_num_threads(args.threads)
    device = hardware(args)
    args_dtype = {'fp32': torch.float32, 'bf16': torch.bfloat16, 'fp16': torch.float16}
    dtype = args_dtype[device['compute_dtype']]
    load = {'local_files_only': True, 'trust_remote_code': False, 'use_safetensors': True,
            'dtype': dtype, 'attn_implementation': 'sdpa'}
    if args.precision == 'nf4':
        load.update(quantization_config=BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type='nf4',
                    bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=dtype), device_map={'': 0})
    tokenizer = AutoTokenizer.from_pretrained(args.base, local_files_only=True, trust_remote_code=False,
                                               padding_side='left')
    prompts = [tokenizer.apply_chat_template(messages({'text': row['text'], 'history': row.get('history', [])}),
                    tokenize=False, add_generation_prompt=True) for row in requests]
    unique = list(dict.fromkeys(prompts))
    model = AutoModelForCausalLM.from_pretrained(args.base, **load)
    if args.precision != 'nf4':
        model.to(args.device)
    raw = {}
    times = {}
    for label in LABELS:
        if label == 'qwen-qlora':
            model = PeftModel.from_pretrained(model, checkpoint, local_files_only=True, is_trainable=False)
        began = time.monotonic()
        outputs = dict(zip(unique, generate(model, tokenizer, unique, args), strict=True))
        raw[label] = [outputs[prompt] for prompt in prompts]
        times[label] = round(time.monotonic()-began, 3)
    metadata = {**device, 'dtype': str(dtype), 'unique_prompts': len(unique)}
    return raw, times, metadata


def evaluate(args, checkpoint, holdout_sha, splits):
    from benchmark import baselines, diagnostics, validate_independent
    from program import controller
    from study import assigned, basic_data, make_reference, summarize

    # Reader runs only after the model, inputs and evaluation configuration are verified.
    data = args.holdout.read_bytes()
    if hashlib.sha256(data).hexdigest() != holdout_sha:
        raise ValueError('Holdout does not match the preregistered SHA256')
    items = json.loads(data)
    if not isinstance(items, list) or not items:
        raise ValueError('Holdout is empty or not an array of benchmark cases')
    validate_independent(items, additional=[row for part in splits.values() for row in part])
    terminal = {normalized(row['text']) for part in splits.values() for row in part}
    if any(normalized(row['text']) in terminal for row in items):
        raise ValueError('Normalized holdout overlaps training/development')
    rows = [assigned(row, index+1) for index, row in enumerate(items)]
    basic = basic_data()
    raw, timing, device = compare_models(args, checkpoint, rows + basic)
    legacy, structure = baselines(args.ruri_assets)
    oracle = make_reference(rows)
    basic_oracle = make_reference(basic)
    results = {}
    basic_results = {}
    generation = {}
    programs = {}
    responses = {}
    for label in LABELS:
        codes = [text.strip().split('\n', 1)[0] for text in raw[label]]
        answers = controller(codes[:len(rows)], rows, legacy, [[] for _ in rows])
        basic_answers = controller(codes[len(rows):], basic, legacy, [[] for _ in basic])
        results[label] = summarize(rows, answers, oracle)
        basic_results[label] = summarize(basic, basic_answers, basic_oracle)['groups']['total']
        programs[label] = codes
        responses[label] = {'holdout': answers, 'basic': basic_answers}
        generation[label] = diagnostics(answers, oracle, rows, codes[:len(rows)])
    if args.compare_legacy:
        for label, model in (('legacy-hybrid', legacy), ('legacy-structure', structure)):
            answers = model.batch(rows)
            basic_answers = model.batch(basic)
            results[label] = summarize(rows, answers, oracle)
            basic_results[label] = summarize(basic, basic_answers, basic_oracle)['groups']['total']
            responses[label] = {'holdout': answers, 'basic': basic_answers}
    args.output.mkdir(parents=True, exist_ok=False)
    save_json(args.output/'outputs.json', {'programs': programs, 'raw_generation': raw, 'answers': responses})
    report = {'n': len(rows), 'basic_n': len(basic), 'holdout_sha256': holdout_sha,
              'lock_sha256': file_hash(args.lock), 'results': results, 'basic': basic_results,
              'generation': generation, 'generation_seconds': timing, 'device': device}
    save_json(args.output/'evaluation.json', report)
    print(json.dumps({name: value['groups']['total'] for name, value in results.items()}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('lock', 'run'))
    parser.add_argument('--lock', type=Path, required=True)
    parser.add_argument('--seal', help='Preregistered holdout SHA256 (lock only)')
    parser.add_argument('--holdout', type=Path, help='Sealed benchmark case JSON (run only)')
    parser.add_argument('--output', type=Path, help='New results directory (run only)')
    parser.add_argument('--data-dir', type=Path, required=True, help='Unpacked training bundle')
    parser.add_argument('--base', type=Path, required=True, help='Local pinned Qwen snapshot')
    parser.add_argument('--adapter', type=Path, required=True, help='Notebook ZIP or unpacked run/checkpoint')
    parser.add_argument('--checkpoint-step', type=int, help='Select an explicit checkpoint step')
    parser.add_argument('--ruri-assets', type=Path, required=True, help='Local Ruri assets for the common controller')
    parser.add_argument('--model', choices=MODELS, default='qwen25-1.5b')
    parser.add_argument('--device', choices=('cpu', 'cuda'), default='cpu')
    parser.add_argument('--precision', choices=('fp32', 'bf16', 'fp16', 'nf4'), default='fp32')
    parser.add_argument('--batch-size', type=int, default=4)
    parser.add_argument('--threads', type=int, default=2)
    parser.add_argument('--compare-legacy', action='store_true', help='Score both legacy Apeir interpreters')
    args = parser.parse_args()
    if args.command == 'lock':
        if not args.seal or not DIGEST.fullmatch(args.seal) or args.holdout or args.output:
            parser.error('lock requires --seal SHA256 and does not accept --holdout or --output')
        if args.lock.exists():
            parser.error('Refusing to replace an existing evaluation lock')
    elif args.seal or not args.holdout or not args.output:
        parser.error('run requires --holdout and --output and reads the seal from --lock')
    elif args.output.exists():
        parser.error('Refusing to replace an existing results directory')
    if min(args.batch_size, args.threads, args.checkpoint_step or 1) <= 0 or args.checkpoint_step == 0:
        parser.error('Batch size, thread count and checkpoint step must be positive')
    if args.device == 'cpu' and args.precision in ('fp16', 'nf4'):
        parser.error('fp16 and NF4 evaluation require CUDA')
    os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                      TOKENIZERS_PARALLELISM='false')
    setup_imports()
    bundle, splits = read_bundle(args.data_dir)
    with adapter_paths(args.adapter, args.checkpoint_step) as (manifest, checkpoint, step):
        signature = freeze_signature(args, manifest, checkpoint, step, bundle)
        if args.command == 'lock':
            args.lock.parent.mkdir(parents=True, exist_ok=True)
            with args.lock.open('x', encoding='utf-8') as stream:
                json.dump({'signature': signature, 'seal': args.seal}, stream, ensure_ascii=False, indent=2)
                stream.write('\n')
            print(f'FROZEN {file_hash(args.lock)}')
            return
        lock = read_json(args.lock)
        if lock['signature'] != signature or not DIGEST.fullmatch(lock['seal']):
            raise ValueError('Frozen model, adapter, research code or evaluation settings changed')
        evaluate(args, checkpoint, lock['seal'], splits)


if __name__ == '__main__':
    main()
