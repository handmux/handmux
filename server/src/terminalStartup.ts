// A shell can still be processing a bracketed paste when the backend acknowledges it.
// Keep Enter separate so it submits the command instead of becoming part of the paste.
export async function submitStartupCommand(
  command: string,
  paste: (text: string) => Promise<unknown>,
  enter: () => Promise<unknown>,
): Promise<void> {
  await paste(command);
  await new Promise<void>(resolve => setTimeout(resolve, 120));
  await enter();
}
