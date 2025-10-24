了解しました。
以下は、**Pure WebRTC / Old SkyWay / New SkyWay（工事中）** の 3 実装を前提にした、最新の完全版 `AGENTS.md` ドラフトです。
構成・方針・テスト方針などすべて統一しており、今後 New SkyWay を実装する際も安全に拡張できるようになっています。

---

# **AGENTS.md**

## 🎯 目的

このリポジトリでは、**複数の WebRTC 実装（Pure / Old SkyWay / New SkyWay）** を
統一インターフェースのもとで切り替え可能にし、機能差を安全に扱うことを目的とする。

- **Pure WebRTC**：ブラウザ標準 API による実装。副作用最小。
- **Old SkyWay**：既存 SkyWay SDK に基づく安定実装。
- **New SkyWay（工事中）**：次世代 SDK 実装予定。現状は枠のみ定義。

共通インターフェースで機能を抽象化し、
main 層では **“どの実装でも同じ処理が動く”** ことを保証する。

---

## 🧩 ディレクトリ構成

```
src/
  ports/                   # 抽象インターフェース層
    webrtc.ts              # WebRTCPort, Caps
    features.ts            # FeatureCaps, FeatureHooks
  adapters/                # 実装層（副作用をここに閉じ込める）
    webrtc/
      pure.ts              # Pure WebRTC
      skyway-old.ts        # Old SkyWay
      skyway-new.ts        # New SkyWay（工事中）
    index.ts               # factory (impl選択)
  app/                     # ユースケース層（pure関数を組み合わせる）
    offer.ts               # Offer 側ロジック
    answer.ts              # Answer 側ロジック
  config/
    flags.ts               # 実装とポリシー設定
  main.ts                  # 司令塔（配線・起動のみ）
```

---

## ⚙️ 設計方針

### 1. **レイヤ構造**

| 層       | 役割                         | 副作用 |
| -------- | ---------------------------- | ------ |
| ports    | 抽象インターフェース宣言     | 無し   |
| adapters | 実装層（副作用をここで完結） | 有り   |
| app      | 純粋ロジックの組み合わせ     | 最小限 |
| main     | 起動・配線                   | 有り   |

### 2. **JS→TS リファクタリング**

既存 JavaScript を TypeScript 化。
暗黙の any を禁止し、**明示的な型と戻り値**を記述する。
複雑な記法は禁止し、未経験者でも編集可能な可読性を維持する

---

## 🧠 WebRTC 抽象モデル

```ts
// src/ports/webrtc.ts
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
```

```ts
// src/ports/features.ts
export type FeatureCaps = {
  supportsGCC: boolean;
  supportsOnnx: boolean;
  supportsSteerComp: boolean;
};

export type FeatureHooks = {
  selectGcc?: (preset: "conservative" | "balanced" | "aggressive") => void;
  inferenceOnnx?: (input: Float32Array) => Promise<Float32Array>;
  compensateSteer?: (raw: number) => number;
};
```

---

## 🧩 実装層（adapters）

### Pure WebRTC

```ts
// src/adapters/webrtc/pure.ts
import { WebRTCPort, Caps } from "../../ports/webrtc";
import { FeatureHooks } from "../../ports/features";

const caps: Caps = {
  data: true,
  simulcast: true,
  svc: false,
  supportsGCC: true,
  supportsOnnx: false,
  supportsSteerComp: true,
};

const feat: FeatureHooks = {
  selectGcc: (p) => console.log("[Pure] GCC preset:", p),
  compensateSteer: (raw) => raw * 0.95,
};

export const PureWebRTC: WebRTCPort = {
  caps,
  feat,
  createPeer: async () => {
    const pc = new RTCPeerConnection();
    return {
      createDataChannel: async (label) => {
        const ch = pc.createDataChannel(label);
        return {
          send: (d) => ch.send(d),
          onMessage: (f) => (ch.onmessage = (e) => f(e.data)),
        };
      },
      createOffer: async () => {
        const o = await pc.createOffer();
        await pc.setLocalDescription(o);
        return pc.localDescription?.sdp ?? "";
      },
      setRemoteDescription: (sdp) =>
        pc.setRemoteDescription({ type: "answer", sdp }),
      close: () => pc.close(),
    };
  },
};
```

---

### Old SkyWay

```ts
// src/adapters/webrtc/skyway-old.ts
import { WebRTCPort, Caps } from "../../ports/webrtc";
import { FeatureHooks } from "../../ports/features";

const caps: Caps = {
  data: true,
  simulcast: false,
  svc: true,
  supportsGCC: false,
  supportsOnnx: true,
  supportsSteerComp: false,
};

const feat: FeatureHooks = {
  inferenceOnnx: async (x) => {
    console.log("[Old SkyWay] Inference via legacy model");
    return x;
  },
};

export const OldSkyWay: WebRTCPort = {
  caps,
  feat,
  createPeer: async () => ({
    createDataChannel: async (_label) => ({
      send: (_) => {},
      onMessage: (_) => {},
    }),
    createOffer: async () => "v=0 ...old-skyway-offer...",
    setRemoteDescription: async (_sdp) => {},
    close: () => console.log("[Old SkyWay] Closed"),
  }),
};
```

---

### New SkyWay（工事中）

```ts
// src/adapters/webrtc/skyway-new.ts
import { WebRTCPort, Caps } from "../../ports/webrtc";
import { FeatureHooks } from "../../ports/features";

// ⚠️ 工事中: New SkyWay SDK 実装予定。現状はダミー定義。
const caps: Caps = {
  data: true,
  simulcast: false,
  svc: true,
  supportsGCC: false,
  supportsOnnx: false,
  supportsSteerComp: false,
};

const feat: FeatureHooks = {};

export const NewSkyWay: WebRTCPort = {
  caps,
  feat,
  createPeer: async () => {
    console.warn("[New SkyWay] 実装準備中 (工事中)...");
    return {
      createDataChannel: async (_label) => ({
        send: () => {},
        onMessage: () => {},
      }),
      createOffer: async () => "v=0 ...new-skyway-placeholder...",
      setRemoteDescription: async (_sdp) => {},
      close: () => {},
    };
  },
};
```

---

## 🏗️ アダプタ選択

```ts
// src/adapters/index.ts
import { WebRTCPort } from "../ports/webrtc";
import { PureWebRTC } from "./webrtc/pure";
import { OldSkyWay } from "./webrtc/skyway-old";
import { NewSkyWay } from "./webrtc/skyway-new";
import { impl } from "../config/flags";

export const makeWebRTC = (): WebRTCPort => {
  switch (impl) {
    case "pure":
      return PureWebRTC;
    case "old-skyway":
      return OldSkyWay;
    case "new-skyway":
      return NewSkyWay;
    default:
      return PureWebRTC;
  }
};
```

---

## ⚙️ 設定とポリシー

```ts
// src/config/flags.ts
export type Impl = "pure" | "old-skyway" | "new-skyway";

const env = (k: string, d: string) =>
  typeof process !== "undefined" && process.env?.[k]
    ? String(process.env[k])
    : d;

export const impl: Impl = env("WEBRTC_IMPL", "pure") as Impl;

export type Policy = {
  useGcc: "always" | "auto" | "never";
  useOnnx: "always" | "auto" | "never";
  useSteerComp: "always" | "auto" | "never";
};

export const policy: Policy = {
  useGcc: "auto",
  useOnnx: "auto",
  useSteerComp: "auto",
};
```

---

## 💡 app 層（ユースケース例）

```ts
// src/app/offer.ts
import { makeWebRTC } from "../adapters";
import { policy } from "../config/flags";

const decide = (p: "always" | "auto" | "never", available: boolean) =>
  p === "always" ? true : p === "never" ? false : available ? true : false;

export const createOfferFlow = async () => {
  const rtc = makeWebRTC();
  const peer = await rtc.createPeer();

  const ch = await peer.createDataChannel("control");
  ch.send("hello");

  const useGcc = decide(policy.useGcc, rtc.caps.supportsGCC);
  const useOnnx = decide(policy.useOnnx, rtc.caps.supportsOnnx);
  const useSteer = decide(policy.useSteerComp, rtc.caps.supportsSteerComp);

  useGcc && rtc.feat.selectGcc?.("balanced");
  const processed = useOnnx
    ? await rtc.feat.inferenceOnnx?.(new Float32Array())
    : undefined;
  const steer = useSteer ? rtc.feat.compensateSteer?.(1.0) : undefined;

  const sdp = await peer.createOffer();
  return { sdp, useGcc, useOnnx, useSteer, processed, steer };
};
```

---

## 🧩 main.ts

```ts
import { createOfferFlow } from "./app/offer";
(async () => {
  const offer = await createOfferFlow();
  console.log(`[${process.env.WEBRTC_IMPL}] Offer Created:`, offer);
})();
```

---

## 📘 コーディング規約

- 関数型優先（副作用は adapters にのみ存在）。
- イミュータブルデータを基本とする。
- 命名規則：

  - `getX` → 純粋
  - `fetchX` / `updateX` → 副作用あり

- 三項演算子を優先（簡潔・直感的）。
- `any` 禁止。明示的な型を指定。
- main には詳細処理を書かない。

---

## ✅ テスト方針

| テスト層     | 対象         | 目的                                                                      |
| ------------ | ------------ | ------------------------------------------------------------------------- |
| **unit**     | domain / app | `decide()` やロジック分岐を網羅                                           |
| **contract** | adapters     | 各 caps の設定が正しいこと                                                |
| **E2E**      | 全実装       | `WEBRTC_IMPL=pure` / `old-skyway` / `new-skyway` で起動し例外が出ないこと |

---

## 🔧 実行例

```bash
# Pure WebRTC
WEBRTC_IMPL=pure pnpm start

# Old SkyWay
WEBRTC_IMPL=old-skyway pnpm start

# New SkyWay（工事中）
WEBRTC_IMPL=new-skyway pnpm start
```

---

## 🚫 禁止事項

- 実装名 (`impl === 'pure'`) で直接 if しない。
- `main.ts` に詳細ロジックを書く。
- caps に存在しない機能を呼び出す。
- 暗黙の any 型を使う。

---

## 📦 PR / CI 条件

1. `pnpm lint && pnpm test` が通過。
2. `WEBRTC_IMPL=pure` / `old-skyway` / `new-skyway` でビルド成功。
3. 差異は `caps` に基づく挙動のみであること。
4. 三項演算子・純粋関数化・モジュール分割の方針を維持。

---

## 💬 エージェントへの指示

> - この AGENTS.md の設計方針を最優先とする。
> - 新しい機能を追加する場合は必ず `caps` と `feat` に反映。
> - New SkyWay 実装は現在工事中。`skyway-new.ts` にはダミー実装を残すこと。
> - コード生成・修正時には `caps × policy` のルールに従うこと。

---

## 🧾 最終まとめ

- 実装：**Pure / Old SkyWay / New SkyWay(工事中)**
- 抽象：**WebRTCPort + caps + feat**
- 判定：**caps × policy** で機能利用を決定。
- main：**配線だけ**（詳細ロジック禁止）。
- JS→TS：**明示的型＋副作用最小**。

---

> 🏗️ **New SkyWay 実装は現在工事中です。**
> 実装準備が整い次第、`src/adapters/webrtc/skyway-new.ts` を更新してください。

---
