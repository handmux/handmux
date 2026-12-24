export function projectReadOwner(
  selection: {projectId: string; roleId: string | null; terminalId?: string} | null,
  epoch: number,
): string {
  return JSON.stringify([selection?.projectId, selection?.roleId, selection?.terminalId, epoch]);
}
