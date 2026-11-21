export function openDocInlineInput(
  node: HTMLElement,
  mount: HTMLElement,
  offset: number,
  onChange: (text: string, stream: boolean) => void,
  onClose: () => void,
  label: string,
): { node: HTMLElement; capture: (stream?: boolean) => void; close: () => void };
