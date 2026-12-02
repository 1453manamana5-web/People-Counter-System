"""Compose research-only app guidance from versioned source facts."""
from dataclasses import dataclass
import re

from integration import NUMERALS, normalized, result_evidence


@dataclass(frozen=True)
class Facet:
    cues: tuple[str, ...]
    evidence: tuple[str, ...]
    deduction: str = ''
    aspect_only: bool = False

    def applies(self, text):
        return all(re.search(cue, text, re.IGNORECASE) for cue in self.cues)

    def position(self, query, aspects):
        for index, aspect in enumerate(aspects):
            if self.applies(aspect):
                return index
        if self.aspect_only or not self.applies(query):
            return None
        # An earlier span can supply scope without determining the answer order.
        def match_strength(aspect):
            return (sum(re.search(cue, aspect, re.IGNORECASE) is not None for cue in self.cues),
                    APP_QUESTION.search(aspect) is not None)

        return max(range(len(aspects)), key=lambda index: match_strength(aspects[index]))


# Each facet binds a topic and the detail being asked about. Joint requirements
# keep common terms (e.g. "端末", "確認", "確定") from selecting arbitrary facts.
BACKUP = r'バックアップ|復元|インポート|(?:JSON|ファイル)[\s\S]{0,80}(?:取り込|読み込)|(?:取り込|読み込).{0,16}(?:保存|記録|回収)?ファイル'
RESTORE_INPUT = re.compile(r'復元(?!用)|インポート|取り込|読み込')
RESTORE_SCOPE = re.compile(r'開催日|本番|試験|運用区分|ファイル|上限|容量|最大|何件')
RESTORE_BOUNDARY = r'復元(?:前|後)|事前条件|必要な条件|運用上.{0,9}条件|書き込.{0,15}(?:条件|有効|許)|現(?:状|在).{0,5}(?:保存|台帳|記録)|手順|順(?:番|序)|確定|権限|管理者|停止|閉場'
RECOVERY_EXPORT = re.compile(
    r'回収(?:用|分|向け)?\s*JSON|JSON.{0,14}(?:回収|未同期|未送信)|(?:未同期|未送信).{0,16}(?:JSON|取り出|書き出)', re.IGNORECASE
)
EXPORT_INTENT = re.compile(r'保存|取り出|書き出|書出|出力|取り寄|ダウンロード|出る|渡|まとめて出')
EXPORT_SCOPE = re.compile(r'含(?:む|め|まれ)|入る|の範囲|の対象|対象範囲|一緒|混じ|混ざ|どこまで')
ASPECT_BOUNDARY = re.compile(r'[。！？?、,\n]+|一方で|あわせて|それから')
MANAGER_REQUEST = r'管理端末|管理用.{0,3}(?:端末|iPad)|副管理者|管理者(?:の)?(?:端末|権限|アカウント)'
SCHEDULE = r'開場.{0,6}予定|閉場.{0,6}予定|予定時刻|日程|開閉場予定'
OFFLINE = r'オフライン|圏外|通信(?:が|を)?(?:切|断|途切|エラー|ない|無い|できな)|回線(?:が|を)?(?:切|落|断|途切|ない|無い)|ネット(?:が|を)?(?:切|落|断|途切)|電波が(?:無|な|届)|Wi-Fi'
RESEND = r'再送|送信|同期|アップロード|送(?:り始|り直|り終|った|る)'
STATION = r'受付|入口|出口|端末|iPad'
MANAGEMENT = re.compile(r'管理(?:画面|アプリ|側|端末|用|(?:の)?iPad)|本部(?:の)?(?:管理|端末|iPad)', re.IGNORECASE)
RECEPTION = re.compile(r'受付|入口|出口|ペアリング|計測端末')
LOCAL_TRIAL = r'端末内.{0,10}(?:試験|セッション|テスト)|(?:ローカル|調整用).{0,8}(?:試験|セッション|テスト)|(?:受付(?:端末)?|認識調整).{0,18}(?:試験|テスト).{0,6}セッション'
ROLE_SWITCH = r'(?:役割|担当|割り当て).{0,11}(?:変更|変え|交代|切り替|切替|移す)|(?:入口|出口)(?:の.{0,6})?(?:を|から|に).{0,14}(?:入口|出口|転用|交代|入れ替)'
DWELL = r'平均(?:の)?滞在|滞在時間.{0,9}平均'
CROSS_DAY_AVERAGE = re.compile(r'(?:全体|全開催日|比較結果|全日).{0,12}(?:平均(?:の)?滞在|平均滞在時間)|(?:平均(?:の)?滞在|平均滞在時間).{0,12}(?:全体|全開催日|各開催日)')
SINGLE_DAY_AVERAGE = re.compile(r'(?:当日|一日だけ|単日|その日|選んだ開催日).{0,15}(?:平均(?:の)?滞在|平均滞在時間)')
RANGE = r'期間|グラフ|選択時刻|指定時刻|その時刻|時刻スライダー'
YEAR = r'年度|年ごと|開催日.{0,9}比較|比較(?:画面|表)'
COMPARISON = YEAR + r'|(?:開催|開場|複数日|イベント).{0,22}(?:比較|比べ)|(?:比較|比べ).{0,18}(?:開催|複数日|イベント)'
FORECAST = r'予測|推計|混雑|見通し'
FORECAST_SCOPE = r'混雑|来場|入場|退場|滞在|通過|閉場|開場|開催'
CLOSING = r'閉場処理|開催日終了|開催日を終|閉場(?:ボタン|段階)|閉場に(?:入|進|移)|閉場.{0,5}(?:開始|操作|した直後)'
FINALIZE = r'集計(?:の|を|が)?確定|確定(?:済み|解除|取り消|取消)'
CORRECTION = r'修正|訂正|補正|編集|直(?:した|す|して)'
CUTOFF = r'(?:指摘|エラー|警告).{0,12}(?:無い|なし|例外|除外)|(?:出|表示)(?:しない|されない|ない)|条件|空欄|未同期'
CLOCK = r'時計|(?:端末|記録)時刻|補正.{0,10}時刻|時刻.{0,10}(?:補正|ずれ)'
SAME_TIME = r'同時刻|同じ(?:補正)?時刻|同一時刻|(?:時刻|日時).{0,7}(?:同じ|一致)|(?:同じ|一致した).{0,5}日時'
PASSAGE = r'入退場|入場|退場|入口|出口|通過'
SETUP = r'準備|再起動|初回|起動し直|立ち上|開き直'
RECONNECT = r'復帰|復旧|再接続|つなぎ直|繋ぎ直|通信が戻|回線.{0,4}戻'
APP_QUESTION = re.compile(r'仕様|仕組|手順|方法|条件|原理|どう|何|なぜ|どこ|いつ|どちら|区別|違い|比較|教え|説明|知りたい|確認したい|できる|できます|いいで|よいで|ですか|ますか|ましたか|でしょう|[？?]')
CANCEL_REQUEST = re.compile(
    r'(?:その|前の|先ほどの|さっきの|今の)(?:依頼|指示|質問|説明|手順|案).{0,12}'
    r'(?:取り消(?:し|す)|キャンセル|やめ|白紙|不要|いりません)'
)
FRESH_REQUEST = re.compile(r'[。！？?、,\n]\s*(?:代わりに|かわりに|別件(?:ですが|で)|改めて)[、,\s]*')
LIVE_CHECK = re.compile(
    r'(?:今朝|昨日|さっき|先ほど|もう|誰か).{0,24}(?:承認|却下|処理).{0,8}(?:した|され|しました|済)|'
    r'(?:実際|現在|今の|今日の|昨日の|現時点).{0,35}(?:何人|何件|何回|実数|調べて|点検して|照合して|測って|読み取って|原因は何でした)|'
    r'いま.{0,12}(?:止ま|停止).{0,15}(?:原因|理由)|(?:最新|現在)の.{0,8}(?:状態|実績|件数|台帳).{0,12}(?:調べ|見せて|出して|見て)'
)
EXPLICIT_OPERATION = re.compile(
    r'(?:復元|送信|再送|同期|再起動|承認|削除|却下|実施|計測|開場|閉場|保存|確定|変更)'
    r'(?:を)?(?:実行)?(?:してください|してほしい|してくれ|しておいて|しといて|して|せよ)'
    r'(?:[。！!、,\s]|$)'
)
REQUIRES_LIVE_SCOPE = re.compile(r'(?:今日|きょう|昨日|きのう|本日|今|現在|前回|先月).{0,20}(?:集計|表示|記録|端末|データ|入場|退場|滞在|未送信|報告)')
WORLD_READ = re.compile(r'(?:照らし合わせ|突き合わせ|検算|点検|集計|数え|確認|報告|見せ|調べ|表示|比較|出し)(?:して|せよ|ください|てくれ|てほし|してから|て)')
NO_OPERATION = re.compile(r'(?:操作|実行|変更)(?:は|を)?(?:禁止|なし|不要|しない|しなくて|行わず|せず)|いじらず|手を加えず')
RECOVERY_ACTION = re.compile(r'復旧|復帰|再接続|再送|再取得|再起動|再初期化')
PLAN_REQUEST = re.compile(r'(?:計画|方針|案)(?:だけ|のみ)?(?:を)?(?:考え|作|組|立て|検討|提案|示|用意)')
SPEC_MARKER = re.compile(r'仕様|仕組|手順|方法|一般に|条件|ルール|表示(?:場所|の意味)|どこで|なぜ|どう(?:扱|動|なる|表示)|区別|どう違|(?:扱い|挙動|動作原理).{0,10}(?:比較|説明|教え)')
QUANTITY = re.compile(r'(?<![\d.])(?:'+NUMERALS+r')\s*(?:人|名|件|回|分|秒|時間)')
NUMBER_QUESTION = re.compile(r'何(?:人|名|件|回|分|秒|時間)|いくつ|計算(?:して|に|でき)|(?:現在|いま)の滞在(?:は|人数)')


FACETS = (
    Facet((BACKUP, RESTORE_SCOPE.pattern), ('restore-backup:1',)),
    Facet((BACKUP, RESTORE_BOUNDARY), ('write-authorization:3','restore-backup:4','restore-backup:5')),
    Facet((BACKUP, r'同一ID|同じID|重複|上書き|競合|IDが同じ'), ('restore-backup:2',)),
    Facet((BACKUP, CORRECTION, r'元|親|直前|依存|参照'), ('restore-backup:3',)),
    Facet((MANAGER_REQUEST, r'申請|承認|登録'), ('manager-approval:1','manager-approval:2','manager-approval:3')),
    Facet((MANAGER_REQUEST, r'匿名|ログイン|認証|サーバー側'), ('manager-authentication:1','manager-authentication:2')),
    Facet((MANAGEMENT.pattern, r'(?<!ブ)ロック|施錠', r'解除|開く|再確認|再認証|権限|セッション'), ('manager-authentication:3',)),
    Facet((r'受付端末|受付.{0,15}申請|ペアリング|(?:入口|出口).{0,6}(?:担当|端末)', r'承認|申請|登録'), ('station-enrollment:2','station-enrollment:3')),
    Facet((r'受付|ペアリング', r'開催.{0,5}(?:情報|一覧|日付)|公開|未登録|申請前'), ('station-enrollment:1',)),
    Facet((r'受付|ペアリング', r'却下|拒否|解除|表示の意味'), ('station-enrollment:4',)),
    Facet((ROLE_SWITCH, STATION + r'|未同期|未送信'), ('station-assignment:1','station-assignment:2','station-assignment:3')),
    Facet((STATION, OFFLINE, SETUP), ('station-approval-cache:1','station-approval-cache:2','capture-offline:1','capture-offline:2','capture-offline:3')),
    Facet((STATION, OFFLINE, r'承認|保存済み|役割'), ('station-approval-cache:1',)),
    Facet((OFFLINE, r'保存済み.{0,6}承認|承認.{0,6}再利用|承認キャッシュ'), ('station-approval-cache:1',)),
    Facet((r'設定.{0,13}(?:拒否|アクセス拒否)|(?:許可|権限)が拒否', r'保存済み.{0,6}承認|承認キャッシュ|受付端末'), ('station-approval-cache:3',)),
    Facet((MANAGEMENT.pattern, OFFLINE, r'見|扱|表示|集計|権限|認証|操作'), ('management-offline:1','management-offline:2')),
    Facet((MANAGEMENT.pattern, OFFLINE, r'操作|設定変更|使える|利用でき'), ('management-offline:3',)),
    Facet((MANAGEMENT.pattern, RECONNECT, r'条件|権限|認証|再開|再び|再確認'), ('management-offline:2','management-offline:3')),
    Facet((OFFLINE + r'|(?:送信|同期).{0,6}(?:エラー|失敗)', r'記録|台帳|残|通過'), ('capture-offline:4',)),
    Facet((r'(?:同期|送信).{0,12}(?:失敗|エラー)|(?:失敗|エラー).{0,8}(?:同期|送信)', r'保存|サーバー|再試行|リトライ'), ('capture-offline:4',), aspect_only=True),
    Facet((r'通過|台帳|受付|計測|端末内|カメラ|IndexedDB', r'(?:保存|IndexedDB)[^。！？!?、]{0,12}(?:失敗|エラー|書けな|できな|壊れ|止ま|停止)'), ('local-storage:4','station-recovery:3')),
    Facet((RESEND, RECONNECT, r'記録|端末|待ち|自動|件|反映'), ('offline-resend:1','offline-resend:2')),
    Facet((RESEND, r'同じ(?:記録|ID|内容)|内容.{0,5}(?:一致|違|変)|ID.{0,5}(?:同|競合)|重複|二重'), ('offline-resend:3',)),
    Facet((RESEND, r'何件ずつ|(?:数|単位|上限|単位)で分け|バッチ|通信.{0,8}切|途中.{0,6}切'), ('capture-offline:4','offline-resend:2')),
    Facet((RESEND, r'同期済|受領済|送信済|反映', r'いつ|どの(?:時点|段階)|成功|確定|取り込'), ('offline-resend:2',), aspect_only=True),
    Facet((RESEND, r'取り出|JSON|回収|書き出'), ('offline-resend:4',)),
    Facet((RECOVERY_EXPORT.pattern,), ('record-exports:3',)),
    Facet((RESEND, r'開始(?:し|した|する)?(?:後|直後|あと)|始め(?:た)?(?:直後|後|あと)|最中|途中|送信中|同期中', r'追加|新しい通過|新規記録|通過.{0,12}増え'), ('local-storage:5',)),
    Facet((r'(?:2|二|複数).{0,7}タブ|リース|同じブラウザ', r'計測|保存|記録|カメラ'), ('local-storage:2',)),
    Facet((LOCAL_TRIAL, r'新規|新しい|作成|作り直|開始|リセット|切り替|やり直', r'タブ|リース|自動計測|記録'), ('trial-session:2','local-storage:2')),
    Facet((SCHEDULE, r'変更|修正|編集|書き換|伸ば|延ば|繰り下|前倒|版|同時'), ('event-schedule:3','event-state:4')),
    Facet((SCHEDULE, r'新規|作成|登録|日間|最大|上限|日付|何日'), ('event-schedule:1','event-schedule:2')),
    Facet((r'開催日|管理端末|イベント', r'版|バージョン|同時|競合|上書き', r'変更|操作|古い|更新|優先'), ('event-state:4',)),
    Facet((CLOSING, r'退場|退出|終了|止ま|停止|計測|継続|確定|段階'), ('event-end:1','event-end:2')),
    Facet((CLOSING, r'承認|割り当て|解除|いつ.{0,8}外'), ('event-end:2','event-end:4')),
    Facet((FINALIZE, r'(?:退場|退出).{0,10}(?:数|計測)|閉場処理|段階'), ('event-end:1','event-end:2')),
    Facet((FINALIZE, r'取消|取り消|取(?:り)?消|解除', r'端末|計測|割り当て|承認|戻|再開'), ('event-end:4','event-end:5')),
    Facet((FINALIZE, r'まだ|どう|条件|段階|順|未同期|確定前|確認|端末|承認'), ('event-end:2','event-end:3','event-end:4')),
    Facet((r'試験|試運転|テスト|練習', r'本番', r'混じ|混ざ|分離|区別|合算|含(?:む|ま)|同じ台帳|本番(?:の)?(?:集計|台帳|記録).{0,8}(?:入|載|反映|移|変|影響|増|減|動)|引き継'), ('operation-scope:2','operation-scope:3')),
    Facet((r'(?:通過|記録|台帳)', CORRECTION, r'履歴|元|理由|残|追え|削除|上書き|無効'), ('record-ledger:3','attendance-counts:1')),
    Facet((CORRECTION, r'競合|相反|複数|二人|2人|別々|同じ(?:直前|親|元)|新しいほう|新しい方|決着'), ('record-ledger:4',)),
    Facet((CORRECTION, r'参照先|(?:元|最初|直前|親)(?:の)?(?:版|記録|データ|行)|前の記録|原票', r'ない|見つから|存在しな|欠け|欠落|不明|孤立'), ('ledger-diagnostics:5',), aspect_only=True),
    Facet((r'通過|台帳|記録', CORRECTION, r'権限|許可|誰が|副管理者|操作主体'), ('write-authorization:2',)),
    Facet((r'受付|ペアリング|カメラ|自動計測', r'通過|台帳|記録', r'権限|登録|保存|送信|同期|反映|書き込|サーバー', r'手動|修正|訂正|編集'), ('write-authorization:1','write-authorization:2')),
    Facet((r'受付|計測端末', r'通過|台帳|記録', r'同期|サーバー|修正|訂正', r'端末内|別に保存|自動だけ|手動'), ('write-authorization:4',)),
    Facet((r'集計|数える|人数|来場者|部員の(?:入場|退場)|(?:入場|退場).{0,10}(?:対象|含|数)', r'部員|スタッフ|無効|有効|除外'), ('attendance-counts:1',), aspect_only=True),
    Facet((r'入場|来場|延べ', r'再入場|別人|ユニーク|一人ずつ|実人数|同じ人|通過回数.*人数'), ('attendance-counts:3','person-detection:5')),
    Facet((PASSAGE, SAME_TIME, r'滞在|最大|ピーク|集計|順番|段差|まとめ|並び|警告'), ('attendance-counts:2',)),
    Facet((PASSAGE, SAME_TIME, r'警告|負|マイナス'), ('ledger-diagnostics:3',)),
    Facet((r'連番|欠損|重複', STATION, r'(?:同じ|別|違|ごと|各).{0,8}(?:番号|端末|連番)|連番'), ('local-storage:3','ledger-diagnostics:2')),
    Facet((r'未同期|未送信|未着|送信済みになら|同期されな|送っていない', r'警告|台帳の指摘', r'経過|何分|何秒|時間|過ぎ|超|いつ'), ('ledger-diagnostics:1',), aspect_only=True),
    Facet((r'滞在|人数|入退場', r'負|マイナス|不一致|ずれ', r'異常|原因|警告|指摘|疑い|断定|調査'), ('ledger-diagnostics:3','ledger-diagnostics:4','ledger-diagnostics:2')),
    Facet((CLOCK + r'|補正で', r'補正|集計範囲|期間集計|時刻を使|警告'), ('clock-correction:1','clock-correction:2','clock-correction:3')),
    Facet((CLOCK, r'(?:誤差|往復).{0,20}(?:大き|超|閾値|上限|サンプル)'), ('clock-correction:4',)),
    Facet((DWELL, CUTOFF), ('dwell-time:2','dwell-time:4')),
    Facet((DWELL, r'算出|計算|式|分母|平均の出し|求め'), ('dwell-time:1','dwell-time:3')),
    Facet((RANGE, r'JSON|バックアップ|開催日全体|全体のデータ|保存データ'), ('period-analysis:2','record-exports:4')),
    Facet((RANGE, r'CSV|PDF|書き出|出力|印刷'), ('period-analysis:3',)),
    Facet((MANAGEMENT.pattern, r'通過.{0,8}(?:記録|履歴|CSV)|(?:入場|退場).{0,6}絞り込', r'CSV|書き出|出力'), ('record-exports:1',)),
    Facet((YEAR, r'三月|四月|3月|4月|境界|年度はいつ'), ('event-comparison:1',),
          'このアプリの比較画面では、年度は4月から翌年3月までです。3月とその次の4月は別年度に入ります。'),
    Facet((COMPARISON, DWELL, r'確定|暫定|未確定|全日|全開催|対象日'), ('event-comparison:4',)),
    Facet((COMPARISON, r'時間当たり|時間あたり|時間ごと|開場時間|期間|本番|試験|稼働時間|開催時間|分母'), ('event-comparison:2','event-comparison:3')),
    Facet((FORECAST, FORECAST_SCOPE, r'件|回|条件|何分|直近|最少|最低|同期|開場'), ('crowd-forecast:1','crowd-forecast:2')),
    Facet((FORECAST, FORECAST_SCOPE, r'閉場(?:予定|後)|時刻.{0,7}(?:以後|以降|先)|何分後'), ('crowd-forecast:3',)),
    Facet((r'遠隔|遠隔操作', r'期限切れ|結果|実行中|送信済|受信|待ち|タイムアウト|受け付け|完了|成功'), ('remote-diagnostics:3',)),
    Facet((r'遠隔|遠隔操作', r'発行|通信|版|同じ対象|割り当て|承認|受理'), ('remote-diagnostics:1','remote-diagnostics:2','remote-diagnostics:4')),
    Facet((r'遠隔', r'非表示|バックグラウンド|裏に|隠れ|前面|別タブ'), ('remote-diagnostics:2',)),
    Facet((r'設定.{0,10}(?:適用|配信|配布|反映|版)|(?:配った|配信した).{0,12}設定', r'確認|確かめ|条件|通信|適用済'), ('station-health:2',), aspect_only=True),
    Facet((r'復旧|再起動|再取得', r'映像|カメラ|認識', r'連続|結果|成功|確認'), ('station-recovery:2',)),
    Facet((r'受付(?:端末|側)|入口端末|出口端末|端末管理|管理(?:アプリ|画面)', r'最後|最終通信|古い|前に.{0,5}正常|前回|最終報告', r'現在|今|状態|正常|扱|鮮度|どの時点'), ('station-health:3',)),
    Facet((r'Luxnora|操作提案|変更案', r'提案|候補|変更案', r'承認|有効|変更|確認|版'), ('luxnora-actions:2',)),
    Facet((r'人物|検出|映像|認識', r'GPU|CPU', r'起動|切り替|使え|動かな|失敗'), ('person-detection:1',)),
    Facet((r'候補|物体検出|人物検出', r'身体部位|胴体|キーポイント', r'段階|順|次に|続け|確認'), ('person-detection:2',)),
    Facet((r'認識|追跡|カメラ|設置|二本のライン', r'横(?:向き|方向)|奥(?:向き|行き)|左右|上下|位置|向き', r'設定変更|変更|変え|直す|動かす|移す|リセット'), ('detection-settings:2',)),
    Facet((r'人物|人体|胴体', r'認識|検出|処理|モデル|範囲|足|身体'), ('person-detection:1','person-detection:2','person-detection:3','person-detection:4')),
    Facet((r'(?:[AB](?:線|から|へ|、)|ライン)', r'正方向|逆方向|逆向き|数|判定|追跡'), ('crossing-logic:1','crossing-logic:2','crossing-logic:3')),
    Facet((r'通過|ライン|追跡|カメラ|計測|認識', r'正方向|逆方向|逆向き', r'加算|数える|カウント|集計|扱い|有効|計測|記録|判定'), ('crossing-logic:1','crossing-logic:2')),
)


def requests_collection(query, aspects, restoring):
    if not restoring:
        return RECOVERY_EXPORT.search(query) is not None
    return any(RECOVERY_EXPORT.search(aspect) and (EXPORT_INTENT.search(aspect) or EXPORT_SCOPE.search(aspect))
               for aspect in aspects)


def source_answer(text):
    """Use only the current turn and avoid shadowing live reads or operations."""
    query = normalized(text)
    canceled = CANCEL_REQUEST.search(query)
    if canceled:
        fresh = FRESH_REQUEST.search(query, canceled.end())
        if not fresh:
            return None
        query = query[fresh.end():]
    if not APP_QUESTION.search(query) or LIVE_CHECK.search(query):
        return None
    if NO_OPERATION.search(query) and RECOVERY_ACTION.search(query) and PLAN_REQUEST.search(query) and RECEPTION.search(query):
        return None
    if EXPLICIT_OPERATION.search(query):
        return None
    if WORLD_READ.search(query) and (REQUIRES_LIVE_SCOPE.search(query) or not SPEC_MARKER.search(query)):
        return None
    if NUMBER_QUESTION.search(query) and len(QUANTITY.findall(query)) >= 2:
        return None
    management_only = MANAGEMENT.search(query) and not RECEPTION.search(query)
    restoring = RESTORE_INPUT.search(query)
    aspects = ASPECT_BOUNDARY.split(query)
    collection = requests_collection(query, aspects, restoring)
    restore_scope = not (collection and restoring) or any(RESTORE_INPUT.search(aspect) and RESTORE_SCOPE.search(aspect)
                                                         for aspect in aspects)
    comparison_average = (re.search(COMPARISON, query) and CROSS_DAY_AVERAGE.search(query)
                          and not SINGLE_DAY_AVERAGE.search(query))
    ranked = [(position, facet) for facet in FACETS if (position := facet.position(query, aspects)) is not None]
    hits = [facet for _, facet in sorted(ranked, key=lambda item: item[0])
            if not (management_only and all(key.startswith(('station-approval-cache:', 'capture-offline:'))
                                           for key in facet.evidence))
            and not (collection and not restoring and any(key.startswith('restore-backup:') for key in facet.evidence))
            and not ('record-exports:3' in facet.evidence and not collection)
            and not ('restore-backup:1' in facet.evidence and not restore_scope)
            and not (comparison_average and all(key.startswith('dwell-time:') for key in facet.evidence))]
    if not hits:
        return None
    evidence = result_evidence(key for facet in hits for key in facet.evidence)
    deductions = [facet.deduction for facet in hits if facet.deduction]
    citations = [f"{fact['text']} [{fact['id']}]" for fact in evidence]
    return {'status': 'answer', 'mode': 'deduce' if deductions else 'knowledge',
            'text': '\n'.join([*deductions, *citations]), 'evidence': evidence,
            'route': 'source-verified'}
