/**
 * Client half of `dsh-auto-effort-think`: a live settings form mounted on both the
 * Plugins page row (`plugins.row.config`) and the Settings panel
 * (`settings.section`). One row config namespace backs both surfaces.
 *
 * The form reads `form.state.value` and writes revision-fenced `mutate` ops;
 * every field is volatile on the host side, so a save applies without a
 * remount.
 */

window.__ModuleLoader__.load({
  id: 'dsh-auto-effort-think',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** The bundle row id; also the Host settings namespace. */
    const ROW_ID = 'auto-effort-think';
    /** Settings navigation section id; paired with a label of the same id. */
    const SECTION_ID = 'auto-effort-think';
    /** Order right after the built-in Plugins section (15). */
    const SECTION_ORDER = 16;

    const FIELDS = ['enabled', 'auxDowngrade', 'auxPurposes', 'auxLevel', 'trace', 'learnEnabled'];

    const PURPOSES = [
      { id: 'session-title', label: '会话标题' },
      { id: 'compaction', label: '上下文压缩' },
      { id: 'auto-review', label: '自动回顾' },
    ];

    const LEVEL_CHOICES = ['off', 'low', 'high', 'xhigh'];

    /** Short description of each level, matching this machine's Strata budgets. */
    const LEVEL_HINTS = {
      off: '关闭思考（不发推理内容）',
      low: '低（512 token 预算）',
      high: '高（1500 token 预算）',
      xhigh: '极高（不设预算上限）',
    };

    const STYLE = `
      .dle-page { max-width: 640px; }
      .dle-section { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); border-radius: 10px; overflow: hidden; }
      .dle-section-head { padding: 12px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
      .dle-section-title { margin: 0; font-size: 13px; font-weight: 600; }
      .dle-section-hint { margin: 3px 0 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dle-row { display: grid; grid-template-columns: minmax(160px, 220px) minmax(0, 1fr); gap: 12px 18px; padding: 12px 14px; border-top: 1px solid var(--dsw-alias-border-l1); align-items: start; }
      .dle-row:first-child { border-top: 0; }
      .dle-row-label { padding-top: 5px; font-weight: 500; }
      .dle-row-hint { grid-column: 2; margin: -4px 0 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dle-control { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
      .dle-inline { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
      .dle-select { box-sizing: border-box; width: 100%; max-width: 320px; padding: 6px 9px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
      .dle-switch { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; user-select: none; }
      .dle-switch input { width: 15px; height: 15px; margin: 0; accent-color: var(--dsw-alias-brand-primary); }
      .dle-footer { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .dle-btn { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 6px 16px; font: inherit; cursor: pointer; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
      .dle-btn-primary { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-brand-primary); color: #fff; }
      .dle-btn:disabled { opacity: .55; cursor: default; }
      .dle-status { font-size: 12px; }
      .dle-status-ok { color: var(--dsw-alias-state-success-primary); }
      .dle-status-error { color: var(--dsw-alias-state-error-primary); }
      .dle-status-muted { color: var(--dsw-alias-label-secondary); }
      .dle-intro { font-size: 12px; color: var(--dsw-alias-label-secondary); }
    `;

    function Switch({ checked, onChange, label, disabled }) {
      return h('label', { className: 'dle-switch' },
        h('input', { type: 'checkbox', checked: checked === true, disabled, onChange: (event) => onChange(event.target.checked) }),
        h('span', null, label));
    }

    function Select({ value, options, onChange, disabled }) {
      return h('select', { className: 'dle-select', value: value ?? '', disabled, onChange: (event) => onChange(event.target.value) },
        options.map((option) => h('option', { key: option.value, value: option.value }, option.label)));
    }

    function asArray(value) {
      return Array.isArray(value) ? value : [];
    }

    function equal(a, b) {
      return JSON.stringify(a) === JSON.stringify(b);
    }

    /** The live form; `form` comes straight from the Plugins row owner. */
    function Page({ form }) {
      const state = form?.state;
      const value = state?.value ?? {};
      const [draft, setDraft] = React.useState(null);
      const [dirty, setDirty] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [message, setMessage] = React.useState(null);
      const serialized = JSON.stringify(value);

      React.useEffect(() => {
        if (dirty) return;
        setDraft(JSON.parse(serialized));
      }, [serialized, dirty]);

      const current = draft ?? value;
      const purposes = asArray(current.auxPurposes);

      if (form === undefined) {
        return h('div', { className: 'dle-page' }, h('style', null, STYLE),
          h('p', { className: 'dle-intro' }, '这里没有拿到本插件的配置表单；请在「插件」页打开本插件行的「配置」。'));
      }
      if (state?.status === 'loading') {
        return h('div', { className: 'dle-page' }, h('style', null, STYLE),
          h('p', { className: 'dle-intro' }, '正在读取插件配置…'));
      }
      if (state?.status === 'unavailable') {
        return h('div', { className: 'dle-page' }, h('style', null, STYLE),
          h('p', { className: 'dle-intro' }, '当前部署没有提供可编辑的插件配置。'));
      }

      const patch = (field, next) => {
        setDirty(true);
        setMessage(null);
        setDraft({ ...(draft ?? value), [field]: next });
      };

      const togglePurpose = (purpose) => {
        const next = purposes.includes(purpose)
          ? purposes.filter((item) => item !== purpose)
          : [...purposes, purpose];
        patch('auxPurposes', next);
      };

      const save = async () => {
        const ops = [];
        for (const field of FIELDS) {
          if (!equal(current[field], value[field])) {
            ops.push({ op: 'set', path: [field], value: current[field] });
          }
        }
        if (ops.length === 0) {
          setMessage({ kind: 'muted', text: '没有需要保存的改动。' });
          return;
        }
        setBusy(true);
        try {
          const accepted = await form.mutate(ops, state.revision);
          if (accepted) {
            setDirty(false);
            setDraft(null);
            setMessage({ kind: 'ok', text: '已保存，立即生效。' });
          } else {
            setMessage({ kind: 'error', text: '保存被拒绝：可能被更高层配置覆盖，或值未通过校验。' });
          }
        } catch (error) {
          setMessage({ kind: 'error', text: `保存失败：${error instanceof Error ? error.message : String(error)}` });
        } finally {
          setBusy(false);
        }
      };

      const reset = async () => {
        const user = state.user !== null && typeof state.user === 'object' ? state.user : {};
        const ops = FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(user, field))
          .map((field) => ({ op: 'unset', path: [field] }));
        if (ops.length === 0) {
          setMessage({ kind: 'muted', text: '没有需要恢复的改动。' });
          return;
        }
        setBusy(true);
        try {
          const accepted = await form.mutate(ops, state.revision);
          if (accepted) {
            setDirty(false);
            setDraft(null);
            setMessage({ kind: 'ok', text: '已恢复默认。' });
          } else {
            setMessage({ kind: 'error', text: '恢复默认被拒绝。' });
          }
        } catch (error) {
          setMessage({ kind: 'error', text: `恢复失败：${error instanceof Error ? error.message : String(error)}` });
        } finally {
          setBusy(false);
        }
      };

      return h('div', { className: 'dle-page' },
        h('style', null, STYLE),
        h('section', { className: 'dle-section' },
          h('div', { className: 'dle-section-head' },
            h('h3', { className: 'dle-section-title' }, '本地思考强度'),
            h('p', { className: 'dle-section-hint' }, '按本地规则为对话自动分配推理强度；显式选择的具体档位不会被覆盖。改动即时生效，无需重启。')),
          h('div', { className: 'dle-row' },
            h('div', { className: 'dle-row-label' }, '启用策略'),
            h('div', { className: 'dle-control' },
              h(Switch, { checked: current.enabled !== false, onChange: (next) => patch('enabled', next), label: '启用本地思考强度策略' }))),
          h('div', { className: 'dle-row' },
            h('div', { className: 'dle-row-label' }, '廉价调用降档'),
            h('div', { className: 'dle-control' },
              h(Switch, { checked: current.auxDowngrade !== false, onChange: (next) => patch('auxDowngrade', next), label: '把 Harness 自己的廉价调用降到低档位' }),
              h('div', { className: 'dle-inline' },
                PURPOSES.map((purpose) => h(Switch, {
                  key: purpose.id,
                  checked: purposes.includes(purpose.id),
                  onChange: () => togglePurpose(purpose.id),
                  label: purpose.label,
                }))))),
          h('div', { className: 'dle-row' },
            h('div', { className: 'dle-row-label' }, '廉价调用档位'),
            h('div', { className: 'dle-control' },
              h(Select, {
                value: current.auxLevel ?? 'off',
                options: LEVEL_CHOICES.map((level) => ({
                  value: level,
                  label: LEVEL_HINTS[level] ? `${level} · ${LEVEL_HINTS[level]}` : level,
                })),
                onChange: (next) => patch('auxLevel', next),
              }),
              h('div', { className: 'dle-row-hint' }, '档位与本地模型对齐：off 关闭思考、low 512、high 1500、xhigh 不限。标题、压缩这类廉价调用用 off 最快。'))),
          h('div', { className: 'dle-row' },
            h('div', { className: 'dle-row-label' }, '调试日志'),
            h('div', { className: 'dle-control' },
              h(Switch, { checked: current.trace === true, onChange: (next) => patch('trace', next), label: '记录每条决策到调试日志（默认关）' }))),
          h('div', { className: 'dle-row' },
            h('div', { className: 'dle-row-label' }, '本地学习'),
            h('div', { className: 'dle-control' },
              h(Switch, { checked: current.learnEnabled !== false, onChange: (next) => patch('learnEnabled', next), label: '按本机历史偏好微调档位（默认开）' }),
              h('div', { className: 'dle-row-hint' }, '样本达到门槛后，对常被重发的提问上调至多一档；只作用于自动档，不覆盖手动选档、廉价调用与子代理。样本仅存本机 data 目录，删除 auto-effort-think-learn.json 即可清空。')))),
        h('div', { className: 'dle-footer' },
          h('button', { className: 'dle-btn dle-btn-primary', disabled: busy, onClick: () => void save() }, busy ? '保存中…' : '保存'),
          h('button', { className: 'dle-btn', disabled: busy, onClick: () => void reset() }, '恢复默认'),
          message ? h('span', { className: `dle-status dle-status-${message.kind}` }, message.text) : null));
    }

    /**
     * Settings section: the shell owns this surface and supplies the `useConfig`
     * hook plus `mutate`; wrap them into the same shape the row form expects.
     */
    function SettingsSection({ useConfig, mutate }) {
      const state = useConfig((snapshot) => snapshot);
      return h(Page, { form: { state, mutate } });
    }

    function apply(ctx) {
      const slots = ctx.get('slots');
      if (slots === undefined) return;

      // Plugins page row: the row owner passes the form directly.
      slots.inject('plugins.row.config', () => slots.register({
        name: 'plugins.row.config',
        key: `dsh-auto-effort-think#${ROW_ID}`,
      }, (props) => h(Page, { form: props.form })));

      // Settings panel: live only while the Host serves this row's namespace.
      ctx.effect(() => ctx.configForms.whileServed([ROW_ID], () => {
        const form = ctx.configForms.get(ROW_ID);
        const offSection = slots.inject('settings.section', () => slots.register({
          name: 'settings.section',
          id: SECTION_ID,
          order: SECTION_ORDER,
          label: () => '本地思考强度',
          inject: () => ({
            mutate: (ops, revision) => form.mutate(ops, revision),
            hooks: {
              config: {
                getSnapshot: () => form.getSnapshot(),
                subscribe: (listener) => form.subscribe(listener),
              },
            },
          }),
        }, SettingsSection));
        return () => offSection();
      }), 'auto-effort-think: settings entry');
    }

    return { inject: ['slots', 'configForms'], apply };
  },
});
