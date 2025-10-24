import type { FeatureCaps, FeatureHooks } from "./features";

export type Caps = {
  data: boolean;
  simulcast: boolean;
  svc: boolean;
} & FeatureCaps;

export interface DataCh {
  send: (d: string | ArrayBuffer) => void;
  onMessage: (f: (d: string | ArrayBuffer) => void) => void;
}

export interface Peer {
  createDataChannel: (label: string) => Promise<DataCh>;
  createOffer: () => Promise<string>;
  setRemoteDescription: (sdp: string) => Promise<void>;
  close: () => void;
}

export interface WebRTCPort {
  readonly caps: Caps;
  readonly feat: FeatureHooks;
  createPeer: () => Promise<Peer>;
}

