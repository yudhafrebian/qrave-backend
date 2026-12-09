-- Foto produk diunggah ke storage (lokal / S3). Kolom imageUrl (URL bebas) diganti key file.
-- Belum ada data production; URL lama tidak bisa dipetakan ke key, jadi dihapus.
ALTER TABLE "Product" DROP COLUMN "imageUrl",
ADD COLUMN     "imageKey" TEXT;
