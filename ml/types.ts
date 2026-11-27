export type Rec = {
  seq: number; ts: number; ts_valid?: boolean; ts_fixed?: boolean; uptime_ms: number; received_at?: number;
  device_id?: string; node?: 'A' | 'B'; role?: string; fw?: string;
  co: { v_pin_mv?: number; v_ao?: number; rs_kohm?: number; r0_kohm?: number; ratio?: number; ppm_est?: number; warming_up?: boolean } | null;
  noise: { rms_mv?: number; p2p_mv?: number; level_db_rel?: number } | null;
  pm?: { pm1?: number; pm25?: number; pm10?: number; ok?: boolean } | null;
  env?: { t_c?: number; rh?: number; ok?: boolean } | null;
  alert?: 'green' | 'yellow' | 'red' | null;
  sys?: { rssi?: number; heap?: number; outbox?: number } | null;
};

export type Wind = { speed: number; dirFrom: number }; // m/s, degrees (meteorological "from")
export type WindAt = (t: number) => Wind | null;

export type Status = 'good' | 'attention' | 'danger';
export type GenState = 'off' | 'warming' | 'running' | 'anomaly';

/** Thresholds (documented in the app): CO — US EPA 1 h NAAQS 35 ppm, WHO 8 h ≈ 9 ppm;
 *  PM2.5 — WHO interim targets (25 / 75 µg/m³, 24 h). */
export const TH = { coAttention: 9, coDanger: 35, pmAttention: 25, pmDanger: 75 };
