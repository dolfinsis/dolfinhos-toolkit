export { DolfinhosAssistant, type DolfinhosAssistantProps } from './assistant.js';
export { DolfinhosProvider, useDolfinhos, type DolfinhosProviderProps, type UseDolfinhosResult } from './provider.js';
export { ArtifactView, formatArtifactValue } from './artifact.js';
export type {
  Artifact,
  ArtifactColumn,
  ChatState,
  DolfinhosEvent,
  PendingApprovalView,
  RunUsage,
  TranscriptMessage,
  TranscriptToolCall,
  TranscriptToolStatus,
} from '@dolfinhos/core/protocol';
