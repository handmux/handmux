export function downloadImage(url: string, name: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = name || 'image';
  try {
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
  }
}

// With an existing Blob the share sheet can open within the original tap.
export async function shareImage(blob: Blob, name: string, type = blob.type): Promise<boolean> {
  const file = new File([blob], name || 'image', { type: type || 'application/octet-stream' });
  const data = { files: [file] };
  if (!navigator.share || !navigator.canShare?.(data)) return false;
  await navigator.share(data);
  return true;
}
