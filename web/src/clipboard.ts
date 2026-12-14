import { isAllowedUploadName } from './uploadTypes.js';

const clipboardImageExtensions: Record<string, string> = {
  'svg+xml': 'svg',
  'x-icon': 'ico',
  'vnd.microsoft.icon': 'ico',
  'x-ms-bmp': 'bmp',
};

function nameClipboardImage(file: File, type: string): File {
  if (isAllowedUploadName(file.name)) return file;
  const subtype = type.slice('image/'.length);
  const name = `clipboard.${clipboardImageExtensions[subtype] ?? subtype}`;
  return isAllowedUploadName(name) ? new File([file], name, { type, lastModified: file.lastModified }) : file;
}

export function clipboardImages(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files).filter(file => file.type.startsWith('image/'));
  if (files.length) return files.map(file => nameClipboardImage(file, file.type));
  // A browser can expose the same image in both lists, or only through items.
  return Array.from(data.items ?? []).flatMap(item => {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) return [];
    const file = item.getAsFile();
    return file ? [nameClipboardImage(file, item.type)] : [];
  });
}

export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    const clipboard = window.isSecureContext ? navigator.clipboard : undefined;
    if (clipboard?.writeText) {
      await clipboard.writeText(text);
      return true;
    }
  } catch { /* Accessing the clipboard itself can throw SecurityError. */ }
  if (typeof document.execCommand !== 'function') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.readOnly = true;
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}
