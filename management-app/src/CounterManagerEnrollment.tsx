import {useEffect, useState} from "react";
import {permissionDenied} from "./counterAuth";
import {decideManagerRequest, requestManagerAccess, watchOwnManagerRequest, watchPendingManagerRequests, type ManagerRequest} from "./counterManagerRequests";

export function ManagerEnrollment({uid, recheck}: {uid: string; recheck: () => void}) {
  const [transferred] = useState(() => {
    try {return sessionStorage.getItem("pcs-manager-transferred") === "1";} catch {return false;}
  });
  const [request, setRequest] = useState<ManagerRequest | null>(null);
  const [connection, setConnection] = useState<"loading" | "ready" | "error">("loading");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => watchOwnManagerRequest(uid, next => {
    setRequest(next);
    setConnection("ready");
  }, () => setConnection("error")), [uid, revision]);

  const status = request?.status;
  useEffect(() => {
    if (connection === "ready" && status === "approved") recheck();
  }, [connection, status, recheck]);

  async function submit() {
    if (busy || connection !== "ready" || status === "pending" || status === "approved") return;
    setBusy(true);
    setNotice("");
    try {
      await requestManagerAccess(uid, name);
    } catch {
      setNotice("申請を送信できませんでした。通信状況を確認して再試行してください。");
    } finally {
      setBusy(false);
    }
  }

  return <div className="cm-gate-state">
    <strong>管理端末の接続申請</strong>
    <p role="status">{connection === "loading" ? "申請状況を確認しています。" : connection === "error" ? "申請状況を確認できません。" :
      status === "pending" ? `「${request!.name}」で申請済みです。管理者が承認すると自動で管理画面が開きます。` :
      status === "approved" ? "承認済みです。管理画面への接続を確認しています。" :
      status === "rejected" ? "申請は却下されました。名前を確認して再申請できます。" :
      transferred ? "管理者権限を渡し、この端末をログアウトしました。もう一度使うには再申請してください。" :
      "名前を入力して申請してください。管理者の承認後、自動で管理画面が開きます。"}</p>
    {connection === "ready" && status !== "pending" && status !== "approved" &&
      <form aria-busy={busy} className="cm-form" onSubmit={event => {event.preventDefault(); void submit();}}>
        <label>名前<input autoComplete="off" value={name} maxLength={40} required onChange={event => setName(event.target.value)} placeholder="例：山田 太郎"/></label>
        <button className="cm-primary" disabled={busy || !name.trim()}>{busy ? "送信中…" : status === "rejected" ? "再申請" : "管理端末の接続を申請する"}</button>
      </form>}
    {notice && <p className="cm-warning" role="alert">{notice}</p>}
    {(connection === "error" || status === "pending" || status === "approved") && <button type="button" onClick={() => {
      setConnection("loading"); setRevision(value => value + 1); recheck();
    }}>承認状況を再確認</button>}
    <details>
      <summary>端末UIDを確認</summary>
      <label className="cm-sr" htmlFor="cm-device-uid">端末UID</label>
      <input className="cm-device-uid" id="cm-device-uid" readOnly value={uid} onFocus={event => event.currentTarget.select()}/>
      <p className="cm-caption">名前が同じ場合は、このUIDを管理者に伝えてください。</p>
      {!status && connection === "ready" && <button type="button" onClick={recheck}>管理者権限を再確認</button>}
    </details>
  </div>;
}

export function useManagerInbox(enabled: boolean) {
  const [requests, setRequests] = useState<ManagerRequest[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    setRequests(null);
    setFailed(false);
    if (!enabled) return;
    return watchPendingManagerRequests(rows => {setRequests(rows); setFailed(false);}, () => {setRequests(null); setFailed(true);});
  }, [enabled, revision]);
  return {requests: enabled ? requests : null, failed, retry: () => setRevision(value => value + 1)};
}

export function ManagerRequestList({requests, failed, retry, enabled,memberOnly=false}: ReturnType<typeof useManagerInbox> & {enabled: boolean;memberOnly?:boolean}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  async function decide(request: ManagerRequest, status: "approved" | "rejected", member=false) {
    if (!enabled || busy) return;
    if(!window.confirm(request.name+"の申請を"+(status==="approved"?(member?"一般部員として承認":"副管理者として承認"):"却下")+"しますか？"))return;
    setBusy(request.uid);
    setNotice("");
    try {
      await decideManagerRequest(request, status, member?"member":"subAdmin");
      setNotice(`${request.name}を${status === "approved" ? (member?"一般部員として承認":"副管理者として承認") : "却下"}しました。`);
    } catch (error) {
      setNotice(error instanceof Error && !("code" in error) ? error.message : permissionDenied(error) ?
        "申請を処理する権限、または端末の最新状態を確認してください。" : "申請を処理できませんでした。通信状況を確認してください。");
    } finally {
      setBusy(null);
    }
  }
  return <section className="cm-section" aria-busy={busy!==null} aria-labelledby="cm-manager-enrollment">
    <h2 id="cm-manager-enrollment">管理端末の申請{requests?.length ? ` · 承認待ち ${requests.length}件` : ""}</h2>
    <p className="cm-caption">名前とUIDを確認して承認すると、選択した権限で使えるようになります。</p>
    {notice && <p className="cm-notice" role="status">{notice}</p>}
    {!enabled ? <p className="cm-empty">管理者の権限を確認できると、申請を処理できます。</p> :
      failed ? <p className="cm-warning" role="status">申請一覧を取得できませんでした。 <button type="button" onClick={retry}>再試行</button></p> :
      !requests ? <p className="cm-empty" role="status">申請を読み込んでいます。</p> :
      !requests.length ? <p className="cm-empty" role="status">承認待ちの申請はありません。</p> :
      <ul className="cm-stations">{requests.map(request => <li key={request.uid}>
        <div className="cm-device-title"><h3>{request.name}</h3><span>承認待ち</span></div>
        <dl className="cm-definition">
          <dt>申請日時</dt><dd>{request.requestedAt.toDate().toLocaleString("ja-JP", {timeZone: "Asia/Tokyo"})}</dd>
          <dt>端末UID</dt><dd><code>{request.uid}</code></dd>
        </dl>
        <div className="cm-form">
          <button type="button" className="cm-primary" disabled={busy !== null} onClick={() => void decide(request, "approved",true)}>一般部員として承認</button>
          {!memberOnly&&<button type="button" disabled={busy !== null} onClick={() => void decide(request, "approved")}>副管理者として承認</button>}
          <button type="button" disabled={busy !== null} onClick={() => void decide(request, "rejected")}>却下</button>
        </div>
      </li>)}</ul>}
  </section>;
}
