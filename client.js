/**
 * dsh-desk-inject — 输入框下方的三态档位开关（自动 / 闲聊 / 工程）。
 *
 * 不另开通信通道：宿主的分档器本来就认消息开头的「闲聊：」/「工程：」前缀，
 * 开关只负责把这个前缀写进草稿。草稿清空（发出去）后自动回到「自动」，
 * 所以「点了就定这一轮」是字面意义上的这一轮。gate.jsonl 里也照旧记得到
 * 「自动=… → 人定=…」的纠错样本。
 */
window.__ModuleLoader__.load({
  id: 'dsh-desk-inject',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'dsh-desk';
    const CHAT_RE = /^(闲聊|聊天|聊会|随便聊)[:：\s]/;
    const WORK_RE = /^(工程|开工|干活)[:：\s]/;
    const CHAT_PREFIX = '闲聊：';
    const WORK_PREFIX = '工程：';
    const ORDER = ['auto', 'chat', 'work'];

    const COPY = {
      zh: {
        label: '台面档位',
        auto: '自动',
        chat: '闲聊',
        work: '工程',
        autoTitle: '默认：按词表自动判断闲聊还是工程',
        chatTitle: '这一轮当闲聊：在开头加「闲聊：」，不摆台面',
        workTitle: '这一轮当工程：在开头加「工程：」，摆出台面',
        chipLocked: '输入里有 @ 引用或 / 命令，先去掉再切档',
        hint: '点一下定这一轮；也可以直接在开头写「闲聊：」或「工程：」。',
      },
      en: {
        label: 'Desk mode',
        auto: 'Auto',
        chat: 'Chat',
        work: 'Work',
        autoTitle: 'Default: let the word list pick chat or work',
        chatTitle: 'Treat this turn as chat: add the chat prefix, no desk',
        workTitle: 'Treat this turn as work: add the work prefix, show the desk',
        chipLocked: 'Remove @ references or / commands from the draft before switching',
        hint: 'Switch this turn’s mode; you can also start the message with the chat or work prefix.',
      },
    };

    const CSS = `
.dsh-desk-mode{display:inline-flex;align-items:center;gap:2px;height:24px;padding:2px;box-sizing:border-box;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover)}
.dsh-desk-mode>button{appearance:none;border:0;margin:0;padding:0 8px;height:20px;border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:500 12px/18px var(--dsw-font-family,inherit);white-space:nowrap;cursor:pointer}
.dsh-desk-mode>button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid);color:var(--dsw-alias-label-primary)}
.dsh-desk-mode>button[data-active="true"]{background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.dsh-desk-mode>button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dsh-desk-mode>button:disabled{opacity:.5;cursor:default}
`;

    function readMode(draft) {
      const text = String(draft || '');
      if (CHAT_RE.test(text)) return { mode: 'chat', rest: text.replace(CHAT_RE, '') };
      if (WORK_RE.test(text)) return { mode: 'work', rest: text.replace(WORK_RE, '') };
      return { mode: 'auto', rest: text };
    }

    function ModeToggle(props) {
      const useInput = props.useInput;
      const inputActions = props.inputActions;
      const t = props.t || ((key) => COPY.zh[key] || key);
      const input = useInput((s) => s);
      if (!input || !inputActions) return null;
      const { mode, rest } = readMode(input.draft);
      const locked = input.phase !== 'plain';
      const hasChips = Array.isArray(input.occurrences) && input.occurrences.length > 0;

      const pick = (next) => {
        if (locked || hasChips || next === mode) return;
        const prefix = next === 'chat' ? CHAT_PREFIX : next === 'work' ? WORK_PREFIX : '';
        inputActions.setDraft(prefix + rest);
        inputActions.persistDraft();
      };

      return h(
        React.Fragment,
        null,
        h('style', null, CSS),
        h(
          'div',
          {
            className: 'dsh-desk-mode',
            role: 'group',
            'aria-label': t('label'),
            title: t('hint'),
          },
          ORDER.map((key) =>
            h(
              'button',
              {
                key,
                type: 'button',
                'data-active': mode === key ? 'true' : undefined,
                'aria-pressed': mode === key,
                disabled: locked || hasChips,
                title: hasChips && key !== mode ? t('chipLocked') : t(key + 'Title'),
                onClick: () => pick(key),
              },
              t(key),
            ),
          ),
        ),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, COPY), 'dsh-desk: mode copy');
        // 挂在输入卡片的工具行，而不是卡片下方的 composer.dock：
        // 新会话是 hero composer，平台只在 variant==='composer' 时渲染 dock，
        // 所以挂 dock 的话新会话看不到。input.left 两种形态都渲染。
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'desk-mode',
              order: 0,
              locale: NS,
            },
            ModeToggle,
          ),
        );
      },
    };
  },
});
