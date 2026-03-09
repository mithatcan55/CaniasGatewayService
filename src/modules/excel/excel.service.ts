// ============================================================
// EXCEL EXPORT SERVİSİ
// ============================================================
//
// İki modda çalışır:
//
// MOD 1: Şablonsuz (Otomatik Excel)
//   Veri dizisinden otomatik Excel oluşturur.
//   Sütun başlıkları = obje key'leri
//
// MOD 2: Şablonlu (Template-based)
//   Önceden yüklenmiş Excel şablonunu açar
//   Belirtilen satırdan itibaren verileri yazar
//   Şablondaki formatlar korunur (yazı tipi, renk, kenarlık)
// ============================================================

import ExcelJS from 'exceljs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface ExcelColumnMapping {
  dataKey: string;      // Veri objesindeki key
  excelColumn: number;  // Excel sütun numarası (1-based)
  label?: string;       // Başlık etiketi
}

interface ExcelTemplateInfo {
  filePath: string;
  sheetName: string;
}

/**
 * Veriyi Excel buffer'ına dönüştürür
 *
 * @param data - Veri dizisi
 * @param template - Excel şablon bilgisi (opsiyonel)
 * @param startRow - Verinin başlayacağı satır (şablonlu modda)
 * @param columnMapping - Sütun eşleme (şablonlu modda)
 * @returns Excel dosyası buffer'ı
 */
export async function exportToExcel(
  data: any[],
  template: ExcelTemplateInfo | null,
  startRow: number = 2,
  columnMapping: ExcelColumnMapping[] | null = null
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();

  if (template && template.filePath) {
    // ─── MOD 2: Şablonlu ───
    const templatePath = path.resolve(template.filePath);
    await workbook.xlsx.readFile(templatePath);
    const worksheet = workbook.getWorksheet(template.sheetName || 'data');

    if (!worksheet) {
      throw new Error(`Excel şablonunda "${template.sheetName}" sayfası bulunamadı`);
    }

    // Verileri şablona yaz
    data.forEach((row, rowIndex) => {
      if (columnMapping && columnMapping.length > 0) {
        // Kolon eşleme varsa: belirtilen sütunlara yaz
        for (const mapping of columnMapping) {
          const cell = worksheet.getCell(startRow + rowIndex, mapping.excelColumn);
          cell.value = row[mapping.dataKey] ?? '';
        }
      } else {
        // Kolon eşleme yoksa: sırayla yaz
        Object.values(row).forEach((value: any, colIndex) => {
          const cell = worksheet.getCell(startRow + rowIndex, colIndex + 1);
          cell.value = value ?? '';
        });
      }
    });
  } else {
    // ─── MOD 1: Şablonsuz (Otomatik) ───
    const worksheet = workbook.addWorksheet('Veri');

    if (data.length === 0) {
      worksheet.addRow(['Veri bulunamadı']);
    } else {
      // Başlık satırı
      const headers = Object.keys(data[0]);
      const headerRow = worksheet.addRow(headers);

      // Başlık stilini ayarla
      headerRow.eachCell((cell) => {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FF4472C4' },
        };
        cell.alignment = { horizontal: 'center' };
        cell.border = {
          top: { style: 'thin' },
          bottom: { style: 'thin' },
          left: { style: 'thin' },
          right: { style: 'thin' },
        };
      });

      // Veri satırları
      for (const row of data) {
        const dataRow = worksheet.addRow(Object.values(row));
        dataRow.eachCell((cell) => {
          cell.border = {
            top: { style: 'thin' },
            bottom: { style: 'thin' },
            left: { style: 'thin' },
            right: { style: 'thin' },
          };
        });
      }

      // Sütun genişliklerini otomatik ayarla
      worksheet.columns.forEach((column) => {
        if (column.values) {
          let maxLength = 10;
          column.values.forEach((val) => {
            const len = val ? String(val).length : 0;
            if (len > maxLength) maxLength = len;
          });
          column.width = Math.min(maxLength + 2, 50);
        }
      });
    }
  }

  // Buffer olarak döndür
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
