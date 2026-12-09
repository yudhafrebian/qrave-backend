// Status siklus hidup proses. Saat draining, /api/health menjawab 503 supaya
// load balancer berhenti mengirim request baru, sementara request berjalan selesai.
let draining = false;

export const isDraining = () => draining;

export function startDraining() {
  draining = true;
}
