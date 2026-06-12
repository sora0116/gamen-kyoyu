export async function createRoom(): Promise<{ token: string; path: string }> {
  const response = await fetch("/api/rooms", { method: "POST" });
  if (!response.ok) throw new Error("ルームを作成できませんでした。");
  return response.json() as Promise<{ token: string; path: string }>;
}

export async function validateRoom(token: string): Promise<void> {
  const response = await fetch(`/api/rooms/${encodeURIComponent(token)}`);
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? "ルームが見つかりません。");
  }
}
