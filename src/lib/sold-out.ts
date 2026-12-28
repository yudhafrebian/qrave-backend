import { businessDate } from "./counter";

// Tanda "habis" berlaku untuk satu tanggal bisnis outlet (kolom @db.Date, dibaca sebagai
// tengah malam UTC). Besoknya produk otomatis tersedia lagi tanpa perlu dinyalakan manual.
export const soldOutDateToday = (timezone: string) =>
  new Date(`${businessDate(timezone)}T00:00:00Z`);

export const isSoldOutToday = (soldOutDate: Date | null | undefined, timezone: string) =>
  !!soldOutDate && soldOutDate.toISOString().slice(0, 10) === businessDate(timezone);

// Tidak bisa dipesan: ditandai habis hari ini, ATAU stoknya dihitung dan sudah 0.
// Stok 0 tidak reset besoknya; harus diisi lagi (restock).
export const isSoldOut = (
  row: { soldOutDate: Date | null; trackStock: boolean; stockQty: number },
  timezone: string,
) => isSoldOutToday(row.soldOutDate, timezone) || (row.trackStock && row.stockQty <= 0);
