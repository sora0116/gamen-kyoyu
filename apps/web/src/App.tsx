import { useEffect, useMemo, useRef, useState } from "react";
import { LIMITS, type RoomSnapshot } from "@gamen-kyoyu/shared";
import { createRoom, validateRoom } from "./api.js";
import { RoomClient, type RemoteShare } from "./room-client.js";

function roomToken(): string | null {
  return location.pathname.match(/^\/rooms\/([A-Za-z0-9_-]{32})$/)?.[1] ?? null;
}

export function App() {
  const token = roomToken();
  if (!token) return <Home />;
  return <Room token={token} />;
}

function Home() {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const create = async () => {
    setCreating(true);
    setError("");
    try {
      const room = await createRoom();
      location.assign(room.path);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "ルームを作成できませんでした。");
      setCreating(false);
    }
  };
  return (
    <main className="landing">
      <section className="hero">
        <p className="eyebrow">SCREEN SHARE</p>
        <h1>見せたい画面を、<br />そのまま共有。</h1>
        <p className="lead">アカウント不要。秘密のURLを共有するだけで、最大30人まで参加できます。</p>
        <button className="primary large" onClick={() => void create()} disabled={creating}>
          {creating ? "作成中..." : "ルームを作る"}
        </button>
        {error && <p className="error">{error}</p>}
      </section>
      <section className="feature-strip">
        <span>最大4画面を同時共有</span><span>音声・カメラなし</span><span>空室後5分で自動終了</span>
      </section>
    </main>
  );
}

function Room({ token }: { token: string }) {
  const [name, setName] = useState(() => sessionStorage.getItem("displayName") ?? "");
  const [status, setStatus] = useState<"checking" | "join" | "joined" | "closed">("checking");
  const [snapshot, setSnapshot] = useState<RoomSnapshot>({ participants: [], shares: [] });
  const [remoteShares, setRemoteShares] = useState<RemoteShare[]>([]);
  const [focused, setFocused] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const clientRef = useRef<RoomClient | undefined>(undefined);

  useEffect(() => {
    void validateRoom(token).then(() => setStatus("join"), (reason) => {
      setError(reason instanceof Error ? reason.message : "ルームを確認できませんでした。");
      setStatus("closed");
    });
  }, [token]);

  useEffect(() => () => clientRef.current?.close(), []);

  const join = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError("");
    const client = new RoomClient(token, {
      snapshot: setSnapshot,
      remoteShare: (share) => setRemoteShares((current) => [...current.filter((item) => item.producerId !== share.producerId), share]),
      shareStopped: (producerId) => {
        setRemoteShares((current) => current.filter((item) => item.producerId !== producerId));
        setFocused((current) => current === producerId ? null : current);
      },
      error: setError,
      closed: () => setStatus("closed"),
      localShareStopped: () => setSharing(false),
    });
    try {
      await client.join(name.trim());
      clientRef.current = client;
      sessionStorage.setItem("displayName", name.trim());
      setStatus("joined");
    } catch (reason) {
      client.close();
      setError(reason instanceof Error ? reason.message : "参加できませんでした。");
    } finally {
      setBusy(false);
    }
  };

  const toggleShare = async () => {
    setBusy(true);
    setError("");
    try {
      if (sharing) {
        await clientRef.current?.stopSharing();
        setSharing(false);
      } else {
        await clientRef.current?.startSharing();
        setSharing(true);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "画面共有を開始できませんでした。");
      setSharing(false);
    } finally {
      setBusy(false);
    }
  };

  const chooseFocus = (producerId: string | null) => {
    setFocused(producerId);
    void clientRef.current?.setFocused(producerId);
  };

  const visibleShares = useMemo(() => {
    if (!focused) return remoteShares;
    return remoteShares.filter((share) => share.producerId === focused);
  }, [focused, remoteShares]);

  if (status === "checking") return <Centered message="ルームを確認しています..." />;
  if (status === "closed") return <Centered message={error || "接続が終了しました。"} home />;
  if (status === "join") {
    return (
      <main className="join-page">
        <section className="join-card">
          <p className="eyebrow">PRIVATE ROOM</p>
          <h1>画面共有に参加</h1>
          <label>表示名
            <input value={name} maxLength={LIMITS.displayNameLength} autoFocus onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && void join()} placeholder="例: Sora" />
          </label>
          <button className="primary" disabled={busy || !name.trim()} onClick={() => void join()}>
            {busy ? "接続中..." : "参加する"}
          </button>
          {error && <p className="error">{error}</p>}
        </section>
      </main>
    );
  }

  return (
    <main className="room">
      <header className="room-header">
        <div><p className="eyebrow">LIVE ROOM</p><strong>画面共有</strong></div>
        <div className="header-actions">
          <span className="count">{snapshot.participants.length} / {LIMITS.maxParticipants} 人</span>
          <button className={sharing ? "danger" : "primary"} onClick={() => void toggleShare()} disabled={busy || (!sharing && snapshot.shares.length >= LIMITS.maxScreenShares)}>
            {sharing ? "共有を停止" : "画面を共有"}
          </button>
        </div>
      </header>
      {error && <div className="toast" onClick={() => setError("")}>{error}</div>}
      <div className="room-body">
        <section className={`stage ${focused ? "focused" : ""}`}>
          {visibleShares.length === 0 ? (
            <div className="empty-state"><div className="screen-icon" /><h2>共有中の画面はありません</h2><p>「画面を共有」からウィンドウやタブを選択してください。</p></div>
          ) : (
            <div className="share-grid">
              {visibleShares.map((share) => <ShareVideo key={share.producerId} share={share} focused={focused === share.producerId} onFocus={chooseFocus} />)}
            </div>
          )}
          {focused && <button className="exit-focus" onClick={() => chooseFocus(null)}>一覧に戻る</button>}
        </section>
        <aside>
          <div className="aside-title"><h2>参加者</h2><span>{snapshot.participants.length}</span></div>
          <ul>{snapshot.participants.map((participant) => (
            <li key={participant.id}><span className="avatar">{participant.displayName.slice(0, 1).toUpperCase()}</span><span className="participant-name">{participant.displayName}</span>{participant.isSharing && <span className="live-dot">共有中</span>}</li>
          ))}</ul>
        </aside>
      </div>
    </main>
  );
}

function ShareVideo({ share, focused, onFocus }: { share: RemoteShare; focused: boolean; onFocus: (id: string | null) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = share.stream;
  }, [share.stream]);
  return (
    <article className="share-tile" onDoubleClick={() => onFocus(focused ? null : share.producerId)}>
      <video ref={ref} autoPlay playsInline />
      <div className="tile-label"><span>{share.displayName}</span><button onClick={() => onFocus(focused ? null : share.producerId)}>{focused ? "縮小" : "拡大"}</button></div>
    </article>
  );
}

function Centered({ message, home = false }: { message: string; home?: boolean }) {
  return <main className="join-page"><section className="join-card"><h1>{message}</h1>{home && <a className="primary link-button" href="/">トップへ戻る</a>}</section></main>;
}
