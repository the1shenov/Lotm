// The direction always comes from debit/credit. Labels only affect reporting.
export const bankKinds = {
  payment: 'Обычная операция',
  refund: 'Возврат',
  adjustedRefund: 'Возврат после корректировки',
  feeRefund: 'Возможный возврат комиссии',
  reversal: 'Отмена операции',
  adjustment: 'Корректировка',
};

export function classifyOperation(description) {
  const value = String(description ?? '').toLowerCase().replaceAll('ё', 'е');
  if (/возврат|возмещен|refund|chargeback/u.test(value)) {
    if (/комисси|fee/u.test(value)) return 'feeRefund';
    if (/корректиров|adjustment/u.test(value)) return 'adjustedRefund';
    return 'refund';
  }
  if (/отмен[аеуия]|аннулир|сторно|reversal|cancelled|canceled/u.test(value)) return 'reversal';
  if (/корректиров|adjustment/u.test(value)) return 'adjustment';
  return 'payment';
}

export function isRefund(tx) {
  return tx.type === 'income' && ['refund', 'adjustedRefund', 'feeRefund', 'reversal'].includes(tx.mbank?.kind);
}

export function validBankMeta(meta) {
  return meta && typeof meta.kind === 'string' && Object.hasOwn(bankKinds, meta.kind)
    && typeof meta.currency === 'string' && /^[A-Z]{3}$/.test(meta.currency)
    && typeof meta.id === 'string' && meta.id.length <= 128;
}

export function isSelected(item, decisions) {
  return item.valid && (decisions.get(item.rowIndex)?.include ?? !item.isDuplicate);
}

export function selectionSummary(preview, decisions) {
  const selected = { count: 0, income: 0n, expense: 0n, refunds: 0n };
  for (const item of preview.items) {
    if (!isSelected(item, decisions)) continue;
    const tx = item.txDraft;
    const amount = BigInt(tx.amount);
    selected.count += 1;
    selected[tx.type] += amount;
    if (isRefund(tx)) selected.refunds += amount;
  }
  selected.projected = preview.accountBalance + selected.income - selected.expense;
  return selected;
}

function matchSide(tx, accountId) {
  if (tx.type === 'transfer') {
    if (tx.accountId === accountId) return { ...tx, type: 'expense' };
    if (tx.toAccountId === accountId) return { ...tx, type: 'income' };
    return null;
  }
  return tx.accountId === accountId ? tx : null;
}

const weakKey = (tx) => JSON.stringify([tx.date, tx.type, tx.amount]);
const exactKey = (tx) => JSON.stringify([
  weakKey(tx), tx.time || '', (tx.comment || '').trim().replace(/\s+/g, ' ').toLowerCase(),
]);
const bankId = (tx) => tx.mbank?.id || '';
function add(index, key, entry) {
  if (!index.has(key)) index.set(key, []);
  index.get(key).push(entry);
}

// One existing posting can cover one occurrence. Allocate ID matches before
// identical descriptions, and only then look for potential manual entries.
export function annotateMBankDuplicates(items, state, accountId) {
  const byId = new Map();
  const exact = new Map();
  const possible = new Map();
  const candidates = items.filter((item) => item.valid);
  for (const tx of state.transactions) {
    const side = matchSide(tx, accountId);
    if (!side || (side.mbank && side.mbank.currency !== state.settings.currencyCode)) continue;
    const entry = { side, used: false };
    if (bankId(side)) add(byId, bankId(side), entry);
    if (tx.type !== 'transfer') add(exact, exactKey(side), entry);
    add(possible, weakKey(side), entry);
  }
  function allocate(index, key, accepts, kind) {
    for (const item of candidates) {
      if (item.duplicateMatch) continue;
      const tx = item.txDraft;
      const match = index.get(key(tx))?.find((entry) => !entry.used && accepts(tx, entry.side));
      if (!match) continue;
      match.used = true;
      item.isDuplicate = kind !== 'possible';
      const { date, time, comment, type, amount } = match.side;
      item.duplicateMatch = { kind, date, time, comment, type, amount };
    }
  }
  allocate(byId, bankId, (a, b) => weakKey(a) === weakKey(b), 'id');
  allocate(exact, exactKey, (a, b) => !bankId(a) || !bankId(b), 'exact');
  allocate(byId, bankId, () => true, 'possible');
  const compatible = (a, b) => !bankId(a) || !bankId(b);
  allocate(possible, weakKey, (a, b) => compatible(a, b) && a.time && a.time === b.time, 'possible');
  allocate(possible, weakKey, (a, b) => compatible(a, b) && (!a.time || !b.time), 'possible');
  allocate(possible, weakKey, (a, b) => !b.mbank, 'possible');

  // Without an ID, identical journeys may be genuine. Keep both selected.
  const groups = new Map();
  for (const item of candidates) {
    const tx = item.txDraft;
    add(groups, bankId(tx) ? 'id:' + bankId(tx) : exactKey(tx), item);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const first = group[0];
    const confirmed = Boolean(bankId(first.txDraft))
      && group.every((item) => weakKey(item.txDraft) === weakKey(first.txDraft));
    for (const item of group) {
      const other = item === first ? group[1] : first;
      item.fileMatch = {
        kind: confirmed ? 'id' : 'possible', first: first.rowIndex, count: group.length,
        rowIndex: other.rowIndex, tx: other.txDraft,
      };
      if (confirmed && item !== first) item.isDuplicate = true;
    }
  }
}
