import { businessDate } from "./counter";

// Tanda "habis" berlaku untuk satu tanggal bisnis outlet (kolom @db.Date, dibaca sebagai
// tengah malam UTC). Besoknya produk otomatis tersedia lagi tanpa perlu dinyalakan manual.
export const soldOutDateToday = (timezone: string) =>
  new Date(`${businessDate(timezone)}T00:00:00Z`);

export const isSoldOutToday = (soldOutDate: Date | null | undefined, timezone: string) =>
  !!soldOutDate && soldOutDate.toISOString().slice(0, 10) === businessDate(timezone);
