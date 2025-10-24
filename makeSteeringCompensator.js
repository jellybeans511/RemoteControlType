// makeSteeringCompensator.js
// μ [s], σ [s], Ts [s], ωc [rad/s] を設定して関数を生成
// inputSteer を渡すと inputCompedSteer を返す

export function makeSteeringCompensator({
  Ts = 0.1, // サンプル周期 10Hz
  mu = 0.2, // 平均遅延 [s]
  sigma = 0.04, // ジッタ [s]
  omegaC = 6.0, // 操舵の代表帯域 [rad/s]（≈1Hz）
  sigma0 = 0.04, // ジッタ基準 [s]
  shaper = "ZVD", // "ZVD" or "GAUSS5"
} = {}) {
  // --- 位相リード設計 (IIR: y[k] = -a1*y[k-1] + b0*u[k] + b1*u[k-1]) ---
  const rho = Math.exp(omegaC * mu);
  const Tb = 1.0 / omegaC;
  const Tl = rho * Tb;
  const K = 2.0 / Ts;

  const a0 = 1 + Tb * K;
  const a1 = 1 - Tb * K;
  const b0 = 1 + Tl * K;
  const b1 = 1 - Tl * K;

  const coef = {
    a1: a1 / a0,
    b0: b0 / a0,
    b1: b1 / a0,
  };

  // --- 状態保持 ---
  let yPrev = 0.0;
  let uPrev = 0.0;
  let buf = [];

  // シェーピング遅延ステップ
  const d1 = Math.max(1, Math.round(mu / Ts));
  const d2 = 2 * d1;
  const dH = Math.max(1, Math.round((0.5 * mu) / Ts));
  const dH1 = dH,
    dH2 = 2 * dH,
    dH3 = 3 * dH,
    dH4 = 4 * dH;
  const bufLen = Math.max(d2 + 1, dH4 + 1);
  buf = Array(bufLen).fill(0.0);
  let bufIdx = 0;

  function pushAndTap(u) {
    const N = buf.length;
    bufIdx = (bufIdx + 1) % N;
    buf[bufIdx] = u;
    const tap = (d) => {
      if (d >= N) return 0.0;
      let i = bufIdx - d;
      if (i < 0) i += N;
      return buf[i];
    };
    return tap;
  }

  // --- メイン関数を返す ---
  return function (inputSteer) {
    let u = inputSteer;

    // (1) 位相リード（平均 μ 補償）
    const beta = 1.0 / (1.0 + Math.pow(sigma / sigma0, 2.0));
    const yLead = -coef.a1 * yPrev + coef.b0 * u + coef.b1 * uPrev;
    let uLead = beta * yLead + (1 - beta) * u;
    yPrev = uLead;
    uPrev = u;

    // (2) ジッタ補償 (ZVD / GAUSS5)
    const tap = pushAndTap(uLead);
    let uComp;
    if (shaper === "ZVD") {
      const u0 = tap(0),
        u1 = tap(d1),
        u2 = tap(d2);
      uComp = 0.25 * u2 + 0.5 * u1 + 0.25 * u0;
    } else {
      const u0 = tap(0),
        uH1 = tap(dH1),
        uH2 = tap(dH2),
        uH3 = tap(dH3),
        uH4 = tap(dH4);
      uComp = (1 * u0 + 4 * uH1 + 6 * uH2 + 4 * uH3 + 1 * uH4) / 16.0;
    }

    return uComp; // === inputCompedSteer
  };
}
