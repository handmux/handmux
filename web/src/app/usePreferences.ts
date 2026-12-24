import { useState, useCallback } from 'react';
import { getChatTone, setChatTone, getConversationFontSize, setConversationFontSize,
  getAgentConversationEnabled } from '../storage.js';
import type { ChatTone, ConversationFontSize } from '../storage.js';
import { detectDevice, getDeviceMode } from '../desktopInput.js';
import { getSnapshotInterval, getTerminalTransport, setSnapshotInterval, setTerminalTransport,
  terminalStreamEnabled } from '../terminalTransport.js';

export function usePreferences() {
  const [detectedDevice] = useState(() => detectDevice());
  const [deviceMode, setDeviceModeState] = useState(getDeviceMode);
  const device = deviceMode === 'auto' ? detectedDevice : deviceMode;
  const desktopInput = device === 'desktop';
  const [terminalTransport, setTerminalTransportState] = useState(getTerminalTransport);
  const [snapshotInterval, setSnapshotIntervalState] = useState(getSnapshotInterval);
  const terminalStream = typeof window !== 'undefined'
    && terminalStreamEnabled(window.location, terminalTransport);
  const [chatTone, setChatToneState] = useState(getChatTone); // 对话-lens colour tone (persisted); default 深墨
  const pickChatTone = (tone: ChatTone) => { setChatTone(tone); setChatToneState(tone); };
  const [conversationFontSize, setConversationFontSizeState] = useState(getConversationFontSize);
  const pickConversationFontSize = (size: ConversationFontSize): void => {
    setConversationFontSize(size);
    setConversationFontSizeState(size);
  };
  const [conversationEnabledByAgent, setConversationEnabledByAgent] = useState<Record<string, boolean>>({});
  const isAgentConversationEnabled = useCallback((agentId: string): boolean => (
    conversationEnabledByAgent[agentId] ?? getAgentConversationEnabled(agentId)
  ), [conversationEnabledByAgent]);
  const chooseTerminalTransport = useCallback((mode: ReturnType<typeof getTerminalTransport>) => {
    setTerminalTransportState(setTerminalTransport(mode));
  }, []);
  const chooseSnapshotInterval = useCallback((intervalMs: ReturnType<typeof getSnapshotInterval>) => {
    setSnapshotIntervalState(setSnapshotInterval(intervalMs));
  }, []);

  return {
    device, isAgentConversationEnabled, detectedDevice, setDeviceModeState,
    conversationEnabledByAgent, setConversationEnabledByAgent, desktopInput, conversationFontSize,
    terminalStream, snapshotInterval, chatTone, pickChatTone, pickConversationFontSize, deviceMode,
    terminalTransport, chooseTerminalTransport, chooseSnapshotInterval,
  };
}
