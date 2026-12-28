import z from "zod";

const text = (max: number) => z.string().trim().min(1).max(max);

export const createSchema = z.object({
  name: text(200),
  displayName: text(120),
  owner: z.object({
    name: text(120),
    email: z.string().trim().toLowerCase().pipe(z.email()),
  }),
  // Konfirmasi mitra memberi kuasa kepada Qrave untuk mengirim data ke Piti.
  consent: z.literal(true),
});

// Field detail mengikuti form verifikasi yang saat ini tersedia di dashboard Piti.
// Piti adalah validator final; payload diteruskan tanpa menyimpan PII di Qrave.
export const verificationSchema = z.record(z.string(), z.unknown()).refine(
  (value) => Object.keys(value).length > 0,
  "Minimal satu data verifikasi harus dikirim",
);

export const payoutAccountSchema = z.record(z.string(), z.unknown()).refine(
  (value) => Object.keys(value).length > 0,
  "Data rekening pencairan harus dikirim",
);

export const submitSchema = z.object({
  // Persetujuan Qrave wajib untuk mencatat izin mitra. Piti hanya meminta
  // kedua field ini pada respons terms_required.
  consent: z.literal(true),
  acceptTerms: z.string().trim().min(1).max(120).optional(),
  ownerEmail: z.string().trim().toLowerCase().pipe(z.email()).optional(),
});

export const signLinkSchema = z.object({
  name: text(120).optional(),
  email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
});

export const selfieLinkSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
});

export type SignLinkInput = z.infer<typeof signLinkSchema>;

export type SubmitInput = z.infer<typeof submitSchema>;

export type CreateInput = z.infer<typeof createSchema>;
