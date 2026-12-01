import { createContext, createElement, useContext, type ReactNode } from 'react';
import type { MediaConnectionInfo } from './hermes/media';

export const TranscriptMediaContext = createContext<MediaConnectionInfo | null>(null);

export function TranscriptMediaProvider({
  value,
  children,
}: {
  value: MediaConnectionInfo | null;
  children: ReactNode;
}) {
  return createElement(TranscriptMediaContext.Provider, { value }, children);
}

export function useTranscriptMedia(): MediaConnectionInfo | null {
  return useContext(TranscriptMediaContext);
}
