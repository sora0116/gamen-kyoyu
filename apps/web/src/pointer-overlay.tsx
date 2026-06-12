import { useEffect, useRef, useState, type RefObject } from "react";
import type { SharedPointer } from "@gamen-kyoyu/shared";

type ContentRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export function PointerOverlay({
  containerRef,
  videoRef,
  pointer,
  interactive = false,
  onPoint,
}: {
  containerRef: RefObject<HTMLElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  pointer: SharedPointer | null;
  interactive?: boolean;
  onPoint?: (x: number, y: number) => void;
}) {
  const [contentRect, setContentRect] = useState<ContentRect | null>(null);
  const dragging = useRef(false);

  useEffect(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return;

    const update = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (!width || !height || !video.videoWidth || !video.videoHeight) {
        setContentRect(null);
        return;
      }
      const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
      const contentWidth = video.videoWidth * scale;
      const contentHeight = video.videoHeight * scale;
      setContentRect({
        left: (width - contentWidth) / 2,
        top: (height - contentHeight) / 2,
        width: contentWidth,
        height: contentHeight,
      });
    };

    const observer = new ResizeObserver(update);
    observer.observe(container);
    video.addEventListener("loadedmetadata", update);
    video.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      video.removeEventListener("loadedmetadata", update);
      video.removeEventListener("resize", update);
    };
  }, [containerRef, videoRef]);

  if (!contentRect) return null;

  const pointFromEvent = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const y = Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height));
    onPoint?.(x, y);
  };

  return (
    <div
      className={`pointer-overlay ${interactive ? "pointer-active" : ""}`}
      style={contentRect}
      onPointerDown={(event) => {
        if (!interactive) return;
        event.preventDefault();
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointFromEvent(event);
      }}
      onPointerMove={(event) => {
        if (interactive && dragging.current) pointFromEvent(event);
      }}
      onPointerUp={(event) => {
        dragging.current = false;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      onPointerCancel={() => {
        dragging.current = false;
      }}
    >
      {pointer && (
        <div
          className="shared-pointer"
          style={{ left: `${pointer.x * 100}%`, top: `${pointer.y * 100}%` }}
        >
          <span className="pointer-dot" />
          <span className="pointer-name">{pointer.displayName}</span>
        </div>
      )}
    </div>
  );
}
