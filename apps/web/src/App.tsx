import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LIMITS, type RoomSnapshot, type SharedPointer } from "@gamen-kyoyu/shared";
import { createRoom, validateRoom } from "./api.js";
import { PointerOverlay } from "./pointer-overlay.js";
import { RoomClient, type LocalShare, type RemoteShare } from "./room-client.js";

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
        <h1>画面共有</h1>
        <button className="primary large" onClick={() => void create()} disabled={creating}>
          {creating ? "作成中" : "ルームを作成"}
        </button>
        {error && <p className="error" role="alert">{error}</p>}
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
  const [participantsOpen, setParticipantsOpen] = useState(true);
  const [headerOpen, setHeaderOpen] = useState(true);
  const [pointer, setPointer] = useState<SharedPointer | null>(null);
  const [pointerTarget, setPointerTarget] = useState<string | null>(null);
  const [localShare, setLocalShare] = useState<LocalShare | null>(null);
  const [previewWindow, setPreviewWindow] = useState<Window | null>(null);
  const clientRef = useRef<RoomClient | undefined>(undefined);
  const previewWindowRef = useRef<Window | null>(null);

  useEffect(() => {
    void validateRoom(token).then(() => setStatus("join"), (reason) => {
      setError(reason instanceof Error ? reason.message : "ルームを確認できませんでした。");
      setStatus("closed");
    });
  }, [token]);

  useEffect(() => () => {
    clientRef.current?.close();
    previewWindowRef.current?.close();
  }, []);

  useEffect(() => {
    if (!localShare) return;
    const timer = window.setInterval(() => {
      if (previewWindowRef.current?.closed) {
        previewWindowRef.current = null;
        setPreviewWindow(null);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [localShare]);

  const openPreviewWindow = (): Window | null => {
    const existing = previewWindowRef.current;
    if (existing && !existing.closed) {
      existing.focus();
      return existing;
    }
    const popup = window.open("", "screen-share-pointer-preview", "popup,width=960,height=640");
    if (!popup) return null;
    popup.document.open();
    popup.document.write("<!doctype html><html lang=\"ja\"><head><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>ポインタ表示</title></head><body class=\"preview-body\"><p class=\"preview-waiting\">画面共有を開始しています</p></body></html>");
    popup.document.close();
    for (const node of document.querySelectorAll('link[rel="stylesheet"], style')) {
      popup.document.head.append(node.cloneNode(true));
    }
    previewWindowRef.current = popup;
    setPreviewWindow(popup);
    return popup;
  };

  const closePreviewWindow = () => {
    previewWindowRef.current?.close();
    previewWindowRef.current = null;
    setPreviewWindow(null);
    setLocalShare(null);
  };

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
        setPointerTarget((current) => current === producerId ? null : current);
      },
      error: setError,
      closed: () => setStatus("closed"),
      localShareStopped: () => {
        setSharing(false);
        closePreviewWindow();
      },
      pointerUpdated: setPointer,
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
        closePreviewWindow();
      } else {
        const sharePromise = clientRef.current?.startSharing();
        const popup = openPreviewWindow();
        const share = await sharePromise;
        if (!share) throw new Error("画面共有を開始できませんでした。");
        setLocalShare(share);
        setSharing(true);
        setPointerTarget(null);
        clientRef.current?.clearPointer();
        if (!popup || popup.closed) {
          setError("ポインタ表示用の別ウィンドウを開けませんでした。");
        }
      }
    } catch (reason) {
      closePreviewWindow();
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
          <h1>画面共有</h1>
          <p className="page-description">表示名を入力して参加してください。</p>
          <label>表示名
            <input value={name} maxLength={LIMITS.displayNameLength} autoFocus onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && void join()} autoComplete="name" />
          </label>
          <button className="primary" disabled={busy || !name.trim()} onClick={() => void join()}>
            {busy ? "接続中" : "参加"}
          </button>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      </main>
    );
  }

  return (
    <main className={`room ${headerOpen ? "" : "header-collapsed"}`}>
      {headerOpen ? (
        <header className="room-header">
          <h1>画面共有</h1>
          <div className="header-actions">
            <span className="count">参加者 {snapshot.participants.length}人</span>
            {sharing && (
              <button type="button" className="secondary" onClick={() => {
                if (!openPreviewWindow()) setError("ポインタ表示用の別ウィンドウを開けませんでした。");
              }}>
                ポインタ表示
              </button>
            )}
            <button
              className={sharing ? "danger" : "primary"}
              onClick={() => void toggleShare()}
              disabled={busy || (!sharing && snapshot.shares.length >= LIMITS.maxScreenShares)}
            >
              {sharing ? "共有を停止" : "画面を共有"}
            </button>
            <button
              type="button"
              className="header-toggle"
              aria-label="タイトルバーを隠す"
              title="タイトルバーを隠す"
              onClick={() => setHeaderOpen(false)}
            >
              <span aria-hidden="true">⌃</span>
            </button>
          </div>
        </header>
      ) : (
        <div className="header-restore-zone">
          <button
            type="button"
            className="header-restore"
            aria-label="タイトルバーを表示"
            title="タイトルバーを表示"
            onClick={() => setHeaderOpen(true)}
          >
            <span aria-hidden="true">⌄</span>
          </button>
        </div>
      )}
      {error && <div className="toast" role="alert"><span>{error}</span><button type="button" onClick={() => setError("")} aria-label="通知を閉じる">閉じる</button></div>}
      <div className={`room-body ${participantsOpen ? "" : "participants-collapsed"}`}>
        <section className={`stage ${focused ? "focused" : ""}`}>
          {visibleShares.length === 0 ? (
            <div className="empty-state"><div className="screen-icon" aria-hidden="true" /><h2>共有中の画面はありません</h2></div>
          ) : (
            <div className={`share-grid share-count-${visibleShares.length}`}>
              {visibleShares.map((share) => (
                <ShareVideo
                  key={share.producerId}
                  share={share}
                  focused={focused === share.producerId}
                  onFocus={chooseFocus}
                  onError={setError}
                  pointer={pointer?.producerId === share.producerId ? pointer : null}
                  pointerMode={pointerTarget === share.producerId}
                  canPoint={!sharing}
                  onTogglePointer={() => {
                    const next = pointerTarget === share.producerId ? null : share.producerId;
                    setPointerTarget(next);
                    if (!next) clientRef.current?.clearPointer();
                  }}
                  onPoint={(x, y) => clientRef.current?.updatePointer(share.producerId, x, y)}
                />
              ))}
            </div>
          )}
          {focused && <button className="exit-focus" onClick={() => chooseFocus(null)}>一覧に戻る</button>}
        </section>
        {participantsOpen ? (
          <aside aria-label="参加者">
            <div className="aside-title">
              <h2>参加者</h2>
              <span>{snapshot.participants.length}</span>
              <button
                type="button"
                className="participants-toggle"
                aria-expanded="true"
                aria-label="参加者を閉じる"
                title="参加者を閉じる"
                onClick={() => setParticipantsOpen(false)}
              >
                <span aria-hidden="true">›</span>
              </button>
            </div>
            <ul>{snapshot.participants.map((participant) => (
              <li key={participant.id}><span className="avatar">{participant.displayName.slice(0, 1).toUpperCase()}</span><span className="participant-name">{participant.displayName}</span>{participant.isSharing && <span className="live-dot">共有中</span>}</li>
            ))}</ul>
          </aside>
        ) : (
          <div className="participants-restore-zone">
            <button
              type="button"
              className="participants-restore"
              aria-expanded="false"
              aria-label="参加者を表示"
              title="参加者を表示"
              onClick={() => setParticipantsOpen(true)}
            >
              <span aria-hidden="true">‹</span>
            </button>
          </div>
        )}
      </div>
      {localShare && previewWindow && !previewWindow.closed && createPortal(
        <PublisherPreview
          share={localShare}
          pointer={pointer?.producerId === localShare.producerId ? pointer : null}
        />,
        previewWindow.document.body,
      )}
    </main>
  );
}

function ShareVideo({
  share,
  focused,
  onFocus,
  onError,
  pointer,
  pointerMode,
  canPoint,
  onTogglePointer,
  onPoint,
}: {
  share: RemoteShare;
  focused: boolean;
  onFocus: (id: string | null) => void;
  onError: (message: string) => void;
  pointer: SharedPointer | null;
  pointerMode: boolean;
  canPoint: boolean;
  onTogglePointer: () => void;
  onPoint: (x: number, y: number) => void;
}) {
  const tileRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsTimerRef = useRef<number | undefined>(undefined);
  const [fullscreen, setFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = share.stream;
  }, [share.stream]);

  useEffect(() => {
    const updateFullscreen = () => {
      const active = document.fullscreenElement === tileRef.current;
      setFullscreen(active);
      setControlsVisible(true);
      if (!active && controlsTimerRef.current !== undefined) {
        window.clearTimeout(controlsTimerRef.current);
        controlsTimerRef.current = undefined;
      }
    };
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", updateFullscreen);
      if (controlsTimerRef.current !== undefined) window.clearTimeout(controlsTimerRef.current);
    };
  }, []);

  const showControlsTemporarily = () => {
    setControlsVisible(true);
    if (controlsTimerRef.current !== undefined) window.clearTimeout(controlsTimerRef.current);
    controlsTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
      controlsTimerRef.current = undefined;
    }, 1800);
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === tileRef.current) {
        await document.exitFullscreen();
      } else {
        if (!tileRef.current?.requestFullscreen) {
          throw new Error("このブラウザでは全画面表示を利用できません。");
        }
        await tileRef.current.requestFullscreen();
      }
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : "全画面表示を開始できませんでした。");
    }
  };

  return (
    <article
      ref={tileRef}
      className={`share-tile ${!controlsVisible ? "controls-hidden" : ""} ${pointerMode ? "pointer-mode" : ""}`}
      onMouseMove={showControlsTemporarily}
      onMouseEnter={showControlsTemporarily}
      onMouseLeave={() => setControlsVisible(false)}
      onPointerDown={showControlsTemporarily}
      onKeyDown={showControlsTemporarily}
    >
      <video ref={videoRef} autoPlay playsInline />
      <PointerOverlay
        containerRef={tileRef}
        videoRef={videoRef}
        pointer={pointer}
        interactive={pointerMode}
        onPoint={onPoint}
      />
      <div className="tile-label">
        <span>{share.displayName}</span>
        <div className="tile-actions">
          {canPoint && (
            <button
              type="button"
              className={pointerMode ? "pointer-button-active" : ""}
              aria-pressed={pointerMode}
              onClick={onTogglePointer}
            >
              ポインタ
            </button>
          )}
          <button type="button" onClick={() => onFocus(focused ? null : share.producerId)}>
            {focused ? "縮小" : "拡大"}
          </button>
          <button type="button" onClick={() => void toggleFullscreen()}>
            {fullscreen ? "全画面を終了" : "全画面"}
          </button>
        </div>
      </div>
    </article>
  );
}

function PublisherPreview({ share, pointer }: { share: LocalShare; pointer: SharedPointer | null }) {
  const containerRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = share.stream;
  }, [share.stream]);

  return (
    <main ref={containerRef} className="publisher-preview">
      <video ref={videoRef} autoPlay muted playsInline />
      <PointerOverlay containerRef={containerRef} videoRef={videoRef} pointer={pointer} />
    </main>
  );
}

function Centered({ message, home = false }: { message: string; home?: boolean }) {
  return <main className="join-page"><section className="join-card status-card"><h1>画面共有</h1><p role={home ? "alert" : "status"}>{message}</p>{home && <a className="primary link-button" href="/">ホームへ戻る</a>}</section></main>;
}
