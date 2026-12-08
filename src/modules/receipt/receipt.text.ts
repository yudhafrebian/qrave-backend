import { money, type MoneyInput } from "../../lib/money";

// Teks polos lebar tetap untuk printer thermal (ESC/POS) atau <pre> di browser.
// 58 mm = 32 karakter, 80 mm = 48 karakter per baris (font standar).

export const PAPER_WIDTHS = [58, 80] as const;
export type PaperWidth = (typeof PAPER_WIDTHS)[number];

export const charsPerLine = (paper: number) => (paper === 80 ? 48 : 32);

// 20000 → "20.000", -5000 → "-5.000", 1500.5 → "1.500,50".
export const formatRupiah = (value: MoneyInput) => {
  const d = money(value);
  const negative = d.isNegative();
  const [int, frac] = d.abs().toFixed(2).split(".") as [string, string];
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}${grouped}${frac === "00" ? "" : `,${frac}`}`;
};

// "10.00" → "10", "2.50" → "2,5"
export const formatRate = (value: MoneyInput) =>
  money(value).toString().replace(".", ",");

// dd/MM/yyyy HH:mm di zona waktu outlet.
export const formatDateTime = (date: Date, timeZone: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
};

// Pecah teks ke beberapa baris selebar `width` (per kata; kata kepanjangan dipotong).
export const wrap = (text: string, width: number): string[] => {
  const out: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (let word of paragraph.split(/\s+/).filter(Boolean)) {
      while (word.length > width) {
        if (line) out.push(line), (line = "");
        out.push(word.slice(0, width));
        word = word.slice(width);
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= width) line += ` ${word}`;
      else out.push(line), (line = word);
    }
    out.push(line);
  }
  return out;
};

export class TextBuilder {
  private readonly lines: string[] = [];
  constructor(readonly width: number) {}

  text(value: string, indent = 0) {
    const pad = " ".repeat(indent);
    for (const l of wrap(value, this.width - indent)) this.lines.push(pad + l);
    return this;
  }

  center(value: string) {
    for (const l of wrap(value, this.width)) {
      const left = Math.floor((this.width - l.length) / 2);
      this.lines.push(" ".repeat(left) + l);
    }
    return this;
  }

  // Kiri dan kanan dalam satu baris; kiri dipecah bila tidak muat.
  row(left: string, right: string, indent = 0) {
    const pad = " ".repeat(indent);
    const room = this.width - indent - right.length - 1;
    const parts = wrap(left, Math.max(room, 1));
    parts.slice(0, -1).forEach((p) => this.lines.push(pad + p));
    const last = parts[parts.length - 1] ?? "";
    this.lines.push(pad + last + " ".repeat(this.width - indent - last.length - right.length) + right);
    return this;
  }

  // "Label: nilai" dengan label rata; nilai yang panjang lanjut sejajar di bawahnya.
  field(label: string, value: string, labelWidth = 5) {
    const prefix = `${label.padEnd(labelWidth)}: `;
    wrap(value, this.width - prefix.length).forEach((l, i) =>
      this.lines.push((i === 0 ? prefix : " ".repeat(prefix.length)) + l),
    );
    return this;
  }

  divider(char = "-") {
    this.lines.push(char.repeat(this.width));
    return this;
  }

  blank() {
    this.lines.push("");
    return this;
  }

  toString() {
    return this.lines.map((l) => l.trimEnd()).join("\n") + "\n";
  }
}
