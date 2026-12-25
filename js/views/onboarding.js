// Onboarding screen for new profiles and verified recovery creation.
import { parseAmountToTyiyn } from '../domain/finance.js';
import { ACCOUNT_PRESETS } from '../platform/storage.js';
import { createAccount } from '../domain/accounts.js';
import { clearNode, el, haptic, icon, openConfirmDialog } from '../ui/components.js';
import { getStorageSession } from '../platform/runtime.js';
import {
  app,
  commitState,
  dom,
  downloadRawAction,
  switchDemoMode,
  toastManager,
} from '../ui/store.js';

export function renderOnboarding(recovery) {
  dom.onboardingRoot.hidden = false;
  clearNode(dom.onboardingRoot);

  let selectedPreset = ACCOUNT_PRESETS[0];
  let decimalMode = 'always';

  const nameInput = el('input', {
    type: 'text',
    className: 'field-input',
    placeholder: 'Например, Азамат',
    value: app.state.settings.userName || '',
    maxLength: 40,
  });

  const accNameInput = el('input', {
    type: 'text',
    className: 'field-input',
    value: selectedPreset.defaultName,
    maxLength: 40,
  });

  const balanceInput = el('input', {
    type: 'text',
    className: 'field-input money',
    inputmode: 'decimal',
    placeholder: '0,00',
    value: '0',
  });

  const errorBox = el('div', { className: 'inline-error', hidden: true });

  const presetWrap = el('div', { className: 'chip-scroll' });
  const presetBtns = ACCOUNT_PRESETS.filter((p) => p.type !== 'custom').map((preset) => {
    const btn = el(
      'button',
      {
        type: 'button',
        className: `chip-btn ${preset.type === selectedPreset.type ? 'is-active' : ''}`,
        onClick: () => {
          selectedPreset = preset;
          accNameInput.value = preset.defaultName;
          presetBtns.forEach((b, idx) => b.classList.toggle('is-active', ACCOUNT_PRESETS[idx] === preset));
        },
      },
      icon(preset.icon, 16),
      preset.defaultName,
    );
    presetWrap.appendChild(btn);
    return btn;
  });

  const decSeg = el('div', { className: 'segmented' });
  const decOptions = [
    { val: 'always', label: '0,00' },
    { val: 'auto', label: 'Авто' },
    { val: 'hide', label: 'Целые' },
  ];
  const decBtns = decOptions.map((opt) => {
    const b = el('button', {
      type: 'button',
      className: `seg-btn ${opt.val === decimalMode ? 'is-active' : ''}`,
      text: opt.label,
      onClick: () => {
        decimalMode = opt.val;
        decBtns.forEach((x, idx) => x.classList.toggle('is-active', decOptions[idx].val === decimalMode));
      },
    });
    decSeg.appendChild(b);
    return b;
  });

  const finishOnboarding = async () => {
    errorBox.hidden = true;
    try {
      const initBalance = balanceInput.value.trim() === ''
        ? 0
        : parseAmountToTyiyn(balanceInput.value, { allowZero: true, allowNegative: true });

      let next = {
        ...app.state,
        onboardingCompleted: true,
        settings: {
          ...app.state.settings,
          userName: nameInput.value.trim(),
          decimalMode,
        },
      };

      if (next.accounts.length === 0) {
        ({ state: next } = createAccount(next, {
          name: accNameInput.value.trim() || selectedPreset.defaultName,
          type: selectedPreset.type,
          initialBalance: initBalance,
          icon: selectedPreset.icon,
          color: selectedPreset.color,
        }));
      }

      const expectedRevision = getStorageSession().revision;
      let verifiedCopy;
      if (recovery?.recoveryBackedUp === false) {
        const confirmed = await openConfirmDialog(dom.dialogRoot, {
          title: 'Заменить повреждённый профиль?',
          message: 'Аварийная копия не создана. Скачайте исходные данные, прежде чем начать заново.',
          extraActions: [downloadRawAction(recovery.recoveryRaw)],
          requiredCopy: recovery.recoveryRaw,
          confirmLabel: 'Начать заново',
          danger: true,
        });
        if (!confirmed) return;
        verifiedCopy = recovery.recoveryRaw;
      }
      haptic(12, next.settings.animations);
      if (!await commitState(next, { animateBalance: true, expectedRevision, verifiedCopy })) return;
      toastManager.show('Профиль готов к работе');
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.hidden = false;
    }
  };

  const container = el(
    'div',
    { className: 'onboarding-container' },
    el(
      'div',
      { className: 'stack-md' },
      el(
        'div',
        { className: 'row-gap', style: { marginTop: '6px' } },
        el(
          'div',
          {
            className: 'icon-badge',
            style: { width: '44px', height: '44px', borderRadius: '14px', backgroundColor: 'var(--color-accent-soft)', color: 'var(--color-accent)' },
          },
          icon('wallet', 22),
        ),
        el(
          'div',
          { className: 'stack-xs', style: { gap: '2px' } },
          el('span', { className: 'metric-sub', text: 'Ledger · KGS' }),
          el('h1', { style: { margin: 0, fontSize: '22px', letterSpacing: '-0.02em' }, text: 'Добро пожаловать' }),
        ),
      ),
      el(
        'p',
        { className: 'text-muted', style: { margin: 0, fontSize: '14px' } },
        'Все финансовые расчёты выполняются локально на вашем устройстве с точностью до тыйына.',
      ),
      el(
        'div',
        { className: 'card stack-md' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Как к вам обращаться' }), nameInput),
        el(
          'div',
          { className: 'field-group' },
          el('label', { className: 'field-label', text: 'Отображение тыйынов' }),
          decSeg,
        ),
      ),
      el(
        'div',
        { className: 'card stack-md' },
        el('h2', { className: 'section-title', text: 'Создайте первый счёт' }),
        presetWrap,
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Название счёта' }), accNameInput),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Текущий остаток (сом)' }), balanceInput),
        errorBox,
      ),
    ),
    el(
      'div',
      { className: 'stack-sm' },
      el('button', {
        type: 'button',
        className: 'btn-primary',
        text: 'Начать учёт финансов',
        onClick: finishOnboarding,
      }),
      el('button', {
        type: 'button',
        className: 'btn-secondary',
        text: 'Включить демонстрационный режим',
        onClick: async () => {
          await switchDemoMode(true, { fromOnboarding: true });
        },
      }),
    ),
  );

  dom.onboardingRoot.appendChild(container);
}

