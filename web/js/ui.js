/**
 * GameVault UI 组件库（spec §3，冻结签名）。
 *
 * 约束：
 * - 组件一律用 createElement/textContent 组装，不使用 innerHTML 拼接用户数据；
 * - 金额/时间格式化集中在本文件；
 * - 模态框统一挂到 document.body，Esc / 点击遮罩关闭，返回的 overlay 带 `.close()`。
 */
let uid = 0;
const nextId = (prefix = 'gv') => `${prefix}-${++uid}`;

/* ------------------------------------------------------------------ base */

/**
 * 创建元素。
 * @param {string} tag
 * @param {object|null} [attrs] class/className、style、dataset、onXxx、DOM 属性
 * @param {...any} children Node / string / number / null / 嵌套数组
 * @returns {HTMLElement}
 */
export function el(tag, attrs = null, ...children) {
  const node = document.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class' || key === 'className') {
        node.className = String(value);
        continue;
      }
      if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
        continue;
      }
      if (key === 'dataset' && typeof value === 'object') {
        for (const [dataKey, dataValue] of Object.entries(value)) {
          if (dataValue !== undefined && dataValue !== null) node.dataset[dataKey] = String(dataValue);
        }
        continue;
      }
      if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
        continue;
      }
      if (key === 'value' || key === 'checked' || key === 'selected' || key === 'disabled') {
        node[key] = value;
        continue;
      }
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (Array.isArray(child)) {
      appendChildren(node, child);
    } else if (child instanceof Node) {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  }
}

/** 文本节点（永不解析 HTML）。 */
export function text(value) {
  return document.createTextNode(value === null || value === undefined ? '' : String(value));
}

/* ------------------------------------------------------------- components */

/** 卡片。 */
export function card({ title, subtitle, actions, body, className } = {}) {
  const section = el('section', {
    className: `card${className ? ` ${className}` : ''}`,
  });
  if (title || subtitle || actions) {
    section.appendChild(
      el(
        'div',
        { className: 'card-head' },
        el(
          'div',
          { className: 'card-heading' },
          title ? el('h2', { className: 'card-title' }, title) : null,
          subtitle ? el('p', { className: 'card-subtitle' }, subtitle) : null,
        ),
        actions ? el('div', { className: 'card-actions' }, actions) : null,
      ),
    );
  }
  section.appendChild(el('div', { className: 'card-body' }, body ?? null));
  return section;
}

/** 指标卡。 */
export function kpi({ label, value, hint, tone } = {}) {
  return el(
    'div',
    { className: `kpi${tone ? ` kpi-${tone}` : ''}` },
    el('div', { className: 'kpi-label' }, label ?? ''),
    el('div', { className: 'kpi-value' }, value === undefined || value === null ? '—' : value),
    hint ? el('div', { className: 'kpi-hint' }, hint) : null,
  );
}

/**
 * 表格。
 * @param {{columns:Array<{key?:string,title:string,render?:Function,align?:string,className?:string,width?:string|number}>,
 *          rows?:Array<object>, empty?:string, onRowClick?:Function, rowKey?:string|Function}} options
 * @returns {HTMLElement} 滚动容器
 */
export function table({ columns = [], rows = [], empty = '暂无数据', onRowClick, rowKey } = {}) {
  const headRow = el(
    'tr',
    null,
    columns.map((column) =>
      el(
        'th',
        {
          className: column.align === 'right' ? 'num' : column.className || undefined,
          style: column.width ? { width: typeof column.width === 'number' ? `${column.width}px` : column.width } : undefined,
        },
        column.title ?? '',
      ),
    ),
  );

  const body = el('tbody');
  if (!Array.isArray(rows) || rows.length === 0) {
    body.appendChild(
      el('tr', null, el('td', { className: 'empty-cell', colspan: String(columns.length) }, empty)),
    );
  } else {
    rows.forEach((row, index) => {
      const tr = el('tr', { className: onRowClick ? 'clickable' : undefined });
      if (rowKey !== undefined) {
        const key = typeof rowKey === 'function' ? rowKey(row, index) : row[rowKey];
        if (key !== undefined && key !== null) tr.dataset.key = String(key);
      }
      for (const column of columns) {
        const content =
          typeof column.render === 'function'
            ? column.render(row, index)
            : column.key !== undefined
              ? row[column.key]
              : '';
        tr.appendChild(
          el(
            'td',
            { className: column.align === 'right' ? 'num' : column.className || undefined },
            content === undefined || content === null || content === '' ? '—' : content,
          ),
        );
      }
      if (typeof onRowClick === 'function') tr.addEventListener('click', () => onRowClick(row, index));
      body.appendChild(tr);
    });
  }

  const element = el('table', { className: 'data-table' }, el('thead', null, headRow), body);
  return el('div', { className: 'table-wrap' }, element);
}

/** 状态徽标。 */
export function badge(value, tone = 'muted') {
  const tones = new Set(['muted', 'brand', 'ok', 'warn', 'danger']);
  return el('span', { className: `badge badge-${tones.has(tone) ? tone : 'muted'}` }, value ?? '');
}

/** 按钮。 */
export function button(
  label,
  { onClick, kind = 'primary', size, disabled = false, type = 'button' } = {},
) {
  const sizeClass = size === 'sm' ? ' btn-sm' : size === 'lg' ? ' btn-lg' : '';
  return el(
    'button',
    {
      type,
      className: `btn btn-${kind}${sizeClass}`,
      disabled: Boolean(disabled),
      onClick: typeof onClick === 'function' ? onClick : undefined,
    },
    label,
  );
}

/**
 * 模态框。
 * @returns {HTMLElement} overlay，附带 `.close()` 与 `.panel`
 */
export function modal({ title, body, actions, width, onClose } = {}) {
  const overlay = el('div', { className: 'modal-overlay', role: 'presentation' });
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    overlay.remove();
    if (!document.querySelector('.modal-overlay')) document.body.classList.remove('modal-open');
    if (typeof onClose === 'function') {
      try {
        onClose();
      } catch {
        /* 关闭回调不影响 UI */
      }
    }
  };

  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    const overlays = document.querySelectorAll('.modal-overlay');
    if (overlays[overlays.length - 1] !== overlay) return;
    event.preventDefault();
    close();
  }

  const panel = el('div', {
    className: 'modal',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title ? String(title) : '对话框',
    style: width ? { maxWidth: typeof width === 'number' ? `${width}px` : width } : undefined,
  });

  const closeButton = el(
    'button',
    { className: 'modal-close', type: 'button', 'aria-label': '关闭', onClick: close },
    '×',
  );

  panel.appendChild(
    el(
      'div',
      { className: 'modal-head' },
      el('h2', { className: 'modal-title' }, title ?? ''),
      closeButton,
    ),
  );
  panel.appendChild(el('div', { className: 'modal-body' }, body ?? null));
  if (actions) panel.appendChild(el('div', { className: 'modal-actions' }, actions));

  overlay.appendChild(panel);
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) close();
  });
  document.addEventListener('keydown', onKeyDown);
  document.body.classList.add('modal-open');
  document.body.appendChild(overlay);

  overlay.close = close;
  overlay.panel = panel;

  const focusTarget = panel.querySelector('input, select, textarea, .modal-actions .btn-primary');
  if (focusTarget) {
    setTimeout(() => {
      if (!closed) focusTarget.focus();
    }, 0);
  }
  return overlay;
}

/** 确认框，返回 Promise<boolean>。 */
export function confirmDialog(message, { danger = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const dialog = modal({
      title: danger ? '危险操作确认' : '确认操作',
      width: 440,
      body: el('p', { className: 'confirm-message' }, message ?? ''),
      actions: [
        button('取消', {
          kind: 'ghost',
          onClick: () => {
            finish(false);
            dialog.close();
          },
        }),
        button(danger ? '确认执行' : '确认', {
          kind: danger ? 'danger' : 'primary',
          onClick: () => {
            finish(true);
            dialog.close();
          },
        }),
      ],
      onClose: () => finish(false),
    });
  });
}

/**
 * 通用表单弹窗。
 *
 * field.type：text/textarea/number/money/select/checkbox/date/time/datetime-local/tel。
 * - money：展示“元”，提交时 ×100 四舍五入为整数分；
 * - datetime-local：提交 epoch ms；
 * - 空字符串 → undefined；
 * - onSubmit 抛错时错误显示在表单内。
 */
export function openForm({
  title,
  fields = [],
  values = {},
  columns = 1,
  submitText = '提交',
  onSubmit,
} = {}) {
  const formId = nextId('gv-form');
  const controls = new Map();
  const form = el('form', { id: formId, className: 'stack', novalidate: true });
  const grid = el('div', {
    className: 'form-grid',
    style: { gridTemplateColumns: `repeat(${Math.max(1, Number(columns) || 1)}, minmax(0, 1fr))` },
  });
  const errorBox = el('div', { className: 'form-error', hidden: true });

  for (const field of fields) {
    const control = createFieldControl(field, values[field.name]);
    controls.set(field.name, control);
    const isCheckbox = field.type === 'checkbox';
    const wrapper = el('div', {
      className: isCheckbox ? 'checkbox-line' : 'field',
      style: field.full ? { gridColumn: '1 / -1' } : undefined,
    });
    if (isCheckbox) {
      wrapper.appendChild(control);
      wrapper.appendChild(
        el(
          'span',
          { className: 'checkbox-text' },
          el(
            'span',
            { className: 'field-label' },
            field.label ?? field.name,
            field.required ? el('span', { className: 'required-mark' }, '*') : null,
          ),
          field.hint ? el('div', { className: 'field-hint' }, field.hint) : null,
        ),
      );
    } else {
      wrapper.appendChild(
        el(
          'label',
          { className: 'field-label', for: control.id },
          field.label ?? field.name,
          field.required ? el('span', { className: 'required-mark' }, '*') : null,
        ),
      );
      wrapper.appendChild(control);
      if (field.hint) wrapper.appendChild(el('div', { className: 'field-hint' }, field.hint));
    }
    grid.appendChild(wrapper);
  }

  form.appendChild(grid);
  form.appendChild(errorBox);

  const submitButton = button(submitText, { kind: 'primary', type: 'submit' });
  submitButton.setAttribute('form', formId);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    if (typeof form.reportValidity === 'function' && !form.reportValidity()) return;
    const result = {};
    for (const field of fields) {
      result[field.name] = readControlValue(field, controls.get(field.name));
    }
    submitButton.disabled = true;
    const originalText = submitButton.textContent;
    submitButton.textContent = '提交中…';
    try {
      await onSubmit?.(result);
      dialog.close();
    } catch (error) {
      errorBox.textContent = error && error.message ? error.message : '提交失败，请重试';
      errorBox.hidden = false;
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = originalText;
    }
  });

  const dialog = modal({
    title: title ?? '编辑',
    width: 560,
    body: form,
    actions: [
      button('取消', { kind: 'ghost', onClick: () => dialog.close() }),
      submitButton,
    ],
  });
  dialog.form = form;
  dialog.showError = (message) => {
    errorBox.textContent = message;
    errorBox.hidden = false;
  };
  return dialog;
}

function createFieldControl(field, value) {
  const type = field.type ?? 'text';
  const controlId = nextId('gv-field');
  const common = {
    id: controlId,
    name: field.name,
    className: type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input',
    placeholder: field.placeholder,
    required: Boolean(field.required),
    disabled: Boolean(field.disabled),
  };

  let control;
  if (type === 'textarea') {
    control = el('textarea', { ...common, rows: field.rows ?? 3 });
    control.value = value === undefined || value === null ? '' : String(value);
  } else if (type === 'select') {
    control = el('select', common);
    const options = normalizeOptions(field.options);
    const hasEmpty = options.some((option) => option.value === '');
    if (!field.required && !hasEmpty) {
      options.unshift({ value: '', label: field.emptyLabel ?? '请选择' });
    } else if (field.required && !hasEmpty) {
      options.unshift({ value: '', label: field.emptyLabel ?? '请选择', disabled: true });
    }
    for (const option of options) {
      const optionNode = el('option', {
        value: option.value,
        disabled: Boolean(option.disabled),
      });
      optionNode.textContent = option.label;
      if (value !== undefined && value !== null && String(value) === String(option.value)) {
        optionNode.selected = true;
      }
      control.appendChild(optionNode);
    }
  } else if (type === 'checkbox') {
    control = el('input', { ...common, className: undefined, type: 'checkbox' });
    control.checked = Boolean(value);
  } else {
    const inputType =
      type === 'money' ? 'number' : type === 'number' ? 'number' : type;
    const attrs = { ...common, type: inputType };
    if (type === 'money') {
      attrs.step = '0.01';
      attrs.min = field.min !== undefined ? field.min : 0;
      attrs.inputmode = 'decimal';
    } else if (type === 'number') {
      attrs.step = field.step !== undefined ? String(field.step) : '1';
      if (field.min !== undefined) attrs.min = String(field.min);
      if (field.max !== undefined) attrs.max = String(field.max);
    }
    if (field.maxlength !== undefined) attrs.maxlength = String(field.maxlength);
    control = el('input', attrs);
    control.value = displayValue(type, value);
  }
  return control;
}

function normalizeOptions(options) {
  if (!Array.isArray(options)) return [];
  return options.map((option) =>
    typeof option === 'object' && option !== null
      ? {
          value: option.value === undefined || option.value === null ? '' : String(option.value),
          label: option.label === undefined ? String(option.value ?? '') : String(option.label),
          disabled: Boolean(option.disabled),
        }
      : { value: String(option), label: String(option), disabled: false },
  );
}

function displayValue(type, value) {
  if (value === undefined || value === null) return '';
  if (type === 'money') {
    const cents = Number(value);
    return Number.isFinite(cents) ? String(cents / 100) : '';
  }
  if (type === 'datetime-local') {
    const ms = Number(value);
    return Number.isFinite(ms) ? datetimeLocalValue(ms) : '';
  }
  return String(value);
}

function readControlValue(field, control) {
  if (!control) return undefined;
  const type = field.type ?? 'text';
  if (type === 'checkbox') return Boolean(control.checked);
  const raw = control.value;
  if (raw === '' || raw === null || raw === undefined) return undefined;
  if (type === 'number') {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (type === 'money') {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.round(parsed * 100) : undefined;
  }
  if (type === 'datetime-local') {
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : undefined;
  }
  return String(raw).trim() === '' ? undefined : String(raw).trim();
}

/** epoch ms → `<input type="datetime-local">` 的本地时间字符串。 */
export function datetimeLocalValue(ms) {
  const date = new Date(Number(ms));
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** datetime-local 字符串 → epoch ms。 */
export function parseDatetimeLocal(value) {
  if (!value) return undefined;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

/** Toast 通知；type：info/success/warn/error。 */
export function toast(message, type = 'info') {
  let container = document.querySelector('.toast-container');
  if (!container) {
    container = el('div', { className: 'toast-container', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(container);
  }
  const tones = new Set(['info', 'success', 'warn', 'error']);
  const node = el(
    'div',
    { className: `toast toast-${tones.has(type) ? type : 'info'}` },
    el('span', { className: 'toast-dot' }),
    el('span', { className: 'toast-text' }, message ?? ''),
  );
  container.appendChild(node);
  setTimeout(() => {
    node.classList.add('toast-out');
    setTimeout(() => node.remove(), 220);
  }, 3200);
}

/** 注入页面局部样式。 */
export function addStyle(css) {
  const tag = el('style', null, String(css ?? ''));
  document.head.appendChild(tag);
  return tag;
}

/* ------------------------------------------------------------ formatting */

/** 整数分 → `¥1,234.00`（负数保留 - 号）。 */
export function fmtMoney(cents) {
  const value = Number(cents);
  if (!Number.isFinite(value)) return '¥0.00';
  const rounded = Math.round(value);
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  const yuan = Math.floor(abs / 100).toLocaleString('zh-CN');
  const fen = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}¥${yuan}.${fen}`;
}

/** epoch ms → `YYYY-MM-DD HH:mm`；dateOnly / timeOnly 可裁剪。 */
export function fmtTime(ms, { dateOnly = false, timeOnly = false } = {}) {
  if (ms === null || ms === undefined || ms === '') return '—';
  const date = new Date(Number(ms));
  if (!Number.isFinite(date.getTime())) return '—';
  const pad = (value) => String(value).padStart(2, '0');
  const dateText = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const timeText = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (dateOnly) return dateText;
  if (timeOnly) return timeText;
  return `${dateText} ${timeText}`;
}

/** 分钟 → `1小时30分`。 */
export function fmtDuration(min) {
  const total = Math.max(0, Math.round(Number(min) || 0));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours > 0 && minutes > 0) return `${hours}小时${minutes}分`;
  if (hours > 0) return `${hours}小时`;
  return `${minutes}分钟`;
}

/** 分钟 → `1 小时 30 分钟`（用于计费说明）。 */
export function fmtMinutesHuman(min) {
  const total = Math.max(0, Math.round(Number(min) || 0));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours > 0 && minutes > 0) return `${hours} 小时 ${minutes} 分钟`;
  if (hours > 0) return `${hours} 小时`;
  return `${minutes} 分钟`;
}

/* --------------------------------------------------------- layout helpers */

/** 空状态。 */
export function emptyState(message, actionLabel, onAction) {
  return el(
    'div',
    { className: 'empty-state' },
    el('div', { className: 'empty-icon' }, '∅'),
    el('p', { className: 'empty-text' }, message ?? '暂无数据'),
    actionLabel
      ? el(
          'div',
          { className: 'empty-action' },
          button(actionLabel, { kind: 'ghost', size: 'sm', onClick: onAction }),
        )
      : null,
  );
}

/** 工具条（横向弹性容器）。 */
export function toolbar(...children) {
  return el('div', { className: 'toolbar inline' }, children);
}

/** 页面级标题区。 */
export function pageHeader({ title, subtitle, actions } = {}) {
  return el(
    'div',
    { className: 'page-head' },
    el(
      'div',
      null,
      el('h2', null, title ?? ''),
      subtitle ? el('p', null, subtitle) : null,
    ),
    actions ? el('div', { className: 'page-head-actions' }, actions) : null,
  );
}
