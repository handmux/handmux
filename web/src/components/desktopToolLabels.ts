import { getLangCode } from '../i18n';

const labels = {
  zh: { split: '左右对照', files: '变更文件', pin: '固定标签' },
  'zh-TW': { split: '左右對照', files: '變更檔案', pin: '固定分頁' },
  ja: { split: '左右に並べて比較', files: '変更ファイル', pin: 'タブを固定' },
  ko: { split: '나란히 비교', files: '변경된 파일', pin: '탭 고정' },
  en: { split: 'Side-by-side diff', files: 'Changed files', pin: 'Pin tab' },
};

export function toolLabel(key: keyof typeof labels.en) {
  return labels[getLangCode()][key];
}
