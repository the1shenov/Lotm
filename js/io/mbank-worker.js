importScripts('../../vendor/xlsx.full.min.js');

self.onmessage = async ({ data }) => {
  try {
    const { parseMBankWorkbook } = await import('./mbank-workbook.js');
    self.postMessage({ statement: parseMBankWorkbook(data, self.XLSX) });
  } catch (error) {
    self.postMessage({ error: error.message || 'Не удалось прочитать выписку MBank' });
  }
};
