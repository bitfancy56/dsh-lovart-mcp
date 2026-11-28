// Lovart account panel for the DSH Web GUI.
// Reads only the plugin's same-origin JSON routes; no tokens are ever shown.
window.__ModuleLoader__.load({
  id: 'dsh-lovart-mcp',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const API = '/lovart-panel-v1/api'

    const cardStyle = {
      border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.25))',
      borderRadius: '10px',
      padding: '12px 14px',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      minWidth: '210px',
      background: 'var(--dsw-alias-bg-elevated, transparent)',
    }
    const pill = (text, tone) => h('span', {
      style: {
        fontSize: '11px',
        lineHeight: '18px',
        padding: '0 8px',
        borderRadius: '999px',
        color: tone === 'ok' ? 'var(--dsw-alias-text-success, #2f9e44)' : tone === 'warn' ? 'var(--dsw-alias-text-warning, #e8590c)' : 'var(--dsw-alias-text-secondary, #888)',
        background: tone === 'ok' ? 'var(--dsw-alias-bg-success-subtle, rgba(47,158,68,.12))' : tone === 'warn' ? 'var(--dsw-alias-bg-warning-subtle, rgba(232,89,12,.12))' : 'var(--dsw-alias-bg-subtle, rgba(127,127,127,.12))',
      },
    }, text)

    const button = (label, onClick, primary) => h('button', {
      onClick,
      style: {
        cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
        borderRadius: '8px',
        padding: '4px 12px',
        fontSize: '12px',
        background: primary ? 'var(--dsw-alias-bg-accent, #3b6cf6)' : 'transparent',
        color: primary ? '#fff' : 'var(--dsw-alias-text-primary, inherit)',
      },
    }, label)

    const note = (text, tone) => h('div', {
      style: {
        fontSize: '11px',
        lineHeight: '17px',
        wordBreak: 'break-all',
        color: tone === 'danger' ? 'var(--dsw-alias-text-danger, #e03131)' : 'var(--dsw-alias-text-secondary, #888)',
      },
    }, text)

    function useStatus() {
      const [data, setData] = React.useState({ loading: true, accounts: [] })
      const [busy, setBusy] = React.useState('')
      const [action, setAction] = React.useState(null)
      const load = React.useCallback(async () => {
        try {
          const response = await fetch(`${API}/status`, { headers: { accept: 'application/json' } })
          const body = await response.json()
          setData({ loading: false, ...body })
        } catch (error) {
          setData({ loading: false, accounts: [], error: String((error && error.message) || error) })
        }
      }, [])
      React.useEffect(() => { void load() }, [load])
      const fail = (message) => setData((current) => ({ ...current, error: message }))
      const login = async (id) => {
        setBusy(id)
        try {
          const response = await fetch(`${API}/login?account=${encodeURIComponent(id)}`, { method: 'POST' })
          if (!response.ok) {
            const body = await response.json().catch(() => ({}))
            fail(body.error || `login failed (${response.status})`)
          }
        } catch (error) {
          fail(String((error && error.message) || error))
        } finally {
          setBusy('')
        }
      }
      const exportAccount = async (id) => {
        setBusy(`export:${id}`)
        try {
          const response = await fetch(`${API}/export?account=${encodeURIComponent(id)}`, { method: 'POST' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) {
            fail(body.error || `export failed (${response.status})`)
            return
          }
          setAction({ kind: 'export', account: id, bundle: body.bundle, key: body.key_file })
        } catch (error) {
          fail(String((error && error.message) || error))
        } finally {
          setBusy('')
        }
      }
      const importBundle = async ({ accountId, bundleText, keyText }) => {
        setBusy('import')
        try {
          const response = await fetch(`${API}/import`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ account: accountId || undefined, bundle: bundleText, key: keyText }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) {
            fail(body.error || `import failed (${response.status})`)
            return
          }
          setAction({ kind: 'import', account: body.account, server: body.server })
          await load()
        } catch (error) {
          fail(String((error && error.message) || error))
        } finally {
          setBusy('')
        }
      }
      const exportState = async () => {
        setBusy('state-export')
        try {
          const response = await fetch(`${API}/state/export`, { method: 'POST' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) {
            fail(body.error || `export failed (${response.status})`)
            return
          }
          setAction({ kind: 'state-export', path: body.path, counts: body.counts })
        } catch (error) {
          fail(String((error && error.message) || error))
        } finally {
          setBusy('')
        }
      }
      const importStateText = async (text) => {
        setBusy('state-import')
        try {
          const response = await fetch(`${API}/state/import`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) {
            fail(body.error || `import failed (${response.status})`)
            return
          }
          setAction({ kind: 'state-import', result: body })
          await load()
        } catch (error) {
          fail(String((error && error.message) || error))
        } finally {
          setBusy('')
        }
      }
      const addAccount = async (id, label) => {
        setBusy('add')
        try {
          const response = await fetch(`${API}/accounts/add`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ account: id, label }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) {
            fail(body.error || `add failed (${response.status})`)
            return false
          }
          setAction({ kind: 'add', id: body.id, label: body.label, saved: body.saved })
          await load()
          return true
        } catch (error) {
          fail(String((error && error.message) || error))
          return false
        } finally {
          setBusy('')
        }
      }
      const removeAccount = async (id) => {
        setBusy(`remove:${id}`)
        try {
          const response = await fetch(`${API}/accounts/remove?account=${encodeURIComponent(id)}`, { method: 'POST' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) {
            fail(body.error || `remove failed (${response.status})`)
            return
          }
          setAction({ kind: 'remove', id: body.id, saved: body.saved })
          await load()
        } catch (error) {
          fail(String((error && error.message) || error))
        } finally {
          setBusy('')
        }
      }
      const saveProxy = async (value) => {
        setBusy('proxy')
        try {
          const response = await fetch(`${API}/proxy`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ proxy: value }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) {
            fail(body.error || `proxy failed (${response.status})`)
            return
          }
          setAction({ kind: 'proxy', proxy: body.proxy })
          await load()
        } catch (error) {
          fail(String((error && error.message) || error))
        } finally {
          setBusy('')
        }
      }
      return { data, busy, action, load, login, addAccount, removeAccount, exportAccount, importBundle, exportState, importStateText, saveProxy }
    }

    function AccountCard({ account, busy, onLogin, onExport, onRemove }) {
      const days = typeof account.expiresInSeconds === 'number' ? Math.round(account.expiresInSeconds / 86400) : undefined
      return h('div', { style: cardStyle },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
          h('strong', { style: { fontSize: '13px' } }, account.label || account.id),
          account.authorized ? pill('已登录', 'ok') : pill('未登录', 'warn'),
        ),
        h('div', { style: { fontSize: '11px', opacity: 0.65 } }, `${account.server} · ${account.id}`),
        h('div', { style: { fontSize: '20px', fontWeight: 600 } },
          typeof account.credits === 'number' ? account.credits.toLocaleString() : '—',
          h('span', { style: { fontSize: '11px', fontWeight: 400, opacity: 0.6, marginLeft: '6px' } }, '积分'),
        ),
        h('div', { style: { fontSize: '11px', opacity: 0.7 } },
          account.member ? '会员' : '非会员',
          days !== undefined ? ` · 令牌 ${days} 天` : '',
          account.connection ? ` · ${account.connection}` : '',
        ),
        h('div', { style: { fontSize: '11px', opacity: 0.6 } },
          typeof account.projectCount === 'number' ? `项目 ${account.projectCount}` : '项目 —',
          typeof account.taskCount === 'number' ? ` · 本地记录任务 ${account.taskCount}` : '',
        ),
        account.error ? h('div', { style: { fontSize: '11px', color: 'var(--dsw-alias-text-danger, #e03131)' } }, account.error) : null,
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '2px' } },
          button(busy === account.id ? '正在打开…' : account.authorized ? '重新登录' : '登录', () => onLogin(account.id), !account.authorized),
          account.authorized ? button(busy === `export:${account.id}` ? '导出中…' : '导出登录', () => onExport(account.id)) : null,
          busy === `remove:${account.id}` ? note('移除中…') : button('移除', () => {
            const ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
              ? window.confirm(`移除账号 ${account.id}？会清除本机令牌并从插件配置里删除。`)
              : false
            if (ok) onRemove(account.id)
          }),
        ),
      )
    }

    function AddAccountBox({ onAdd, busy }) {
      const idRef = React.useRef(null)
      const labelRef = React.useRef(null)
      const [message, setMessage] = React.useState('')
      const submit = async () => {
        const id = idRef.current ? String(idRef.current.value || '').trim() : ''
        if (!id) {
          setMessage('先填一个账号 id，例如 c。')
          return
        }
        setMessage('添加中…')
        const label = labelRef.current ? String(labelRef.current.value || '').trim() : ''
        const ok = await onAdd(id, label)
        if (ok && idRef.current) idRef.current.value = ''
        if (ok && labelRef.current) labelRef.current.value = ''
        setMessage(ok ? '' : '添加失败，看上面的提示。')
      }
      return h('div', {
        style: {
          border: '1px dashed var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
          borderRadius: '10px',
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        },
      },
        h('div', { style: { fontSize: '12px', fontWeight: 600 } }, '新增账号'),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' } },
          h('input', {
            ref: idRef,
            placeholder: '账号 id，如 c',
            style: {
              fontSize: '11px',
              padding: '4px 8px',
              borderRadius: '6px',
              border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
              background: 'transparent',
              color: 'inherit',
              width: '130px',
            },
          }),
          h('input', {
            ref: labelRef,
            placeholder: '显示名（可留空）',
            style: {
              fontSize: '11px',
              padding: '4px 8px',
              borderRadius: '6px',
              border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
              background: 'transparent',
              color: 'inherit',
              width: '170px',
            },
          }),
          button(busy === 'add' ? '添加中…' : '添加账号', submit, true),
        ),
        h('div', { style: { fontSize: '11px', opacity: 0.6 } }, '加好后点那张卡片上的「登录」，仪表里授权对应账号。'),
        message ? note(message) : null,
      )
    }

    function ImportBox({ onImport, busy }) {
      const bundleRef = React.useRef(null)
      const keyRef = React.useRef(null)
      const accountRef = React.useRef(null)
      const [message, setMessage] = React.useState('')
      const submit = async () => {
        const bundleFile = bundleRef.current && bundleRef.current.files ? bundleRef.current.files[0] : undefined
        const keyFile = keyRef.current && keyRef.current.files ? keyRef.current.files[0] : undefined
        if (!bundleFile || !keyFile) {
          setMessage('请选择凭据包和密钥文件。')
          return
        }
        setMessage('导入中…')
        const accountId = accountRef.current ? String(accountRef.current.value || '').trim() : ''
        await onImport({
          accountId,
          bundleText: await bundleFile.text(),
          keyText: await keyFile.text(),
        })
        setMessage('')
      }
      const inputStyle = {
        fontSize: '11px',
        color: 'var(--dsw-alias-text-secondary, #888)',
      }
      return h('div', {
        style: {
          border: '1px dashed var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
          borderRadius: '10px',
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        },
      },
        h('div', { style: { fontSize: '12px', fontWeight: 600 } }, '导入另一台机器的登录'),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' } },
          h('label', { style: inputStyle }, '凭据包 ', h('input', { type: 'file', ref: bundleRef, accept: '.json' })),
          h('label', { style: inputStyle }, '密钥文件 ', h('input', { type: 'file', ref: keyRef })),
          h('input', {
            ref: accountRef,
            placeholder: '导入到账号（可留空）',
            style: {
              fontSize: '11px',
              padding: '4px 8px',
              borderRadius: '6px',
              border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
              background: 'transparent',
              color: 'inherit',
              width: '150px',
            },
          }),
          button(busy === 'import' ? '导入中…' : '导入', submit),
        ),
        message ? note(message) : null,
      )
    }

    function StateBox({ onExport, onImport, busy }) {
      const fileRef = React.useRef(null)
      const [message, setMessage] = React.useState('')
      const submit = async () => {
        const file = fileRef.current && fileRef.current.files ? fileRef.current.files[0] : undefined
        if (!file) {
          setMessage('请选择记录文件。')
          return
        }
        setMessage('导入中…')
        await onImport(await file.text())
        setMessage('')
      }
      return h('div', {
        style: {
          border: '1px dashed var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
          borderRadius: '10px',
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        },
      },
        h('div', { style: { fontSize: '12px', fontWeight: 600 } }, '任务与素材记录'),
        h('div', { style: { fontSize: '11px', opacity: 0.6 } }, '只包含任务 ID、状态、产物链接和上传记录，不含任何令牌。'),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' } },
          button(busy === 'state-export' ? '导出中…' : '导出全部记录', () => onExport()),
          h('label', { style: { fontSize: '11px', color: 'var(--dsw-alias-text-secondary, #888)' } },
            '选择记录文件 ',
            h('input', { type: 'file', ref: fileRef, accept: '.json' }),
          ),
          button(busy === 'state-import' ? '导入中…' : '导入记录', submit),
        ),
        message ? note(message) : null,
      )
    }

    function SwitchBoardBox() {
      const [board, setBoard] = React.useState(null)
      const [busyId, setBusyId] = React.useState('')
      const [error, setError] = React.useState('')
      React.useEffect(() => {
        let alive = true
        fetch(`${API}/switches`, { headers: { accept: 'application/json' } })
          .then((response) => response.json())
          .then((body) => { if (alive) setBoard(body) })
          .catch((failure) => { if (alive) setError(String((failure && failure.message) || failure)) })
        return () => { alive = false }
      }, [])
      const toggle = async (payload) => {
        const key = payload.groupId || payload.id || ''
        setBusyId(key)
        try {
          const response = await fetch(`${API}/switches`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) {
            setError(body.error || `切换失败（${response.status}）`)
            return
          }
          setError('')
          if (body.board) setBoard(body.board)
          else if (body.board === undefined) setBoard((current) => current)
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
        } finally {
          setBusyId('')
        }
      }
      if (board === null) {
        return h('div', { style: { fontSize: '12px', opacity: 0.6 } }, error || '模型与能力加载中…')
      }
      if (!board || !Array.isArray(board.groups)) {
        return h('div', {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
            borderRadius: '10px',
            padding: '10px 12px',
          },
        },
          h('div', { style: { fontSize: '13px', fontWeight: 600 } }, '模型与能力'),
          note(error || board.error || '开关看板没拿到数据，刷新页面再试；账号卡片不受影响。', 'danger'),
        )
      }
      const totals = board.totals || { tools: 0, models: 0, disabledItems: 0, disabledGroups: 0 }
      const chip = (item) => h('button', {
        key: `${item.kind}:${item.id}`,
        type: 'button',
        title: item.detail || item.label,
        disabled: busyId !== '' && busyId !== item.id,
        onClick: () => toggle({ id: item.id, kind: item.kind }),
        style: {
          font: 'inherit',
          fontSize: '11px',
          lineHeight: '18px',
          padding: '1px 7px',
          borderRadius: '999px',
          cursor: 'pointer',
          border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
          background: item.disabled ? 'rgba(127,127,127,.10)' : 'transparent',
          color: item.disabled ? 'var(--dsw-alias-text-secondary, #888)' : 'inherit',
          textDecoration: item.disabled ? 'line-through' : 'none',
          opacity: busyId === item.id ? 0.5 : 1,
        },
      }, item.label)
      const groupRow = (group) => h('div', {
        key: group.id,
        style: { display: 'flex', flexDirection: 'column', gap: '4px', padding: '6px 0' },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          h('button', {
            type: 'button',
            disabled: busyId !== '' && busyId !== group.id,
            onClick: () => toggle({ groupId: group.id }),
            style: {
              font: 'inherit',
              fontSize: '11px',
              lineHeight: '18px',
              padding: '1px 8px',
              borderRadius: '6px',
              cursor: 'pointer',
              border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
              background: group.disabled ? 'rgba(127,127,127,.10)' : 'transparent',
              color: 'inherit',
            },
          }, group.disabled ? `启用「${group.label}」整组` : `关闭「${group.label}」整组`),
          h('span', { style: { fontSize: '11px', opacity: 0.55 } },
            `${group.kind === 'tool' ? '能力' : '模型'} · ${group.items.length} 项`),
        ),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } }, group.items.map(chip)),
      )
      const toolGroups = board.groups.filter((group) => group.kind === 'tool')
      const modelGroups = board.groups.filter((group) => group.kind === 'model')
      return h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
          border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
          borderRadius: '10px',
          padding: '10px 12px',
        },
      },
        h('div', { style: { fontSize: '13px', fontWeight: 600 } }, '模型与能力'),
        h('div', { style: { fontSize: '11px', opacity: 0.65 } },
          '点名字可单独开关，点「关闭整组」可一次关掉一组。关闭后对应的 MCP 工具会从 DSH 里消失，模型也不能被用于生成。'),
        error ? note(error, 'danger') : null,
        h('div', { style: { display: 'flex', gap: '16px', flexWrap: 'wrap', fontSize: '11px', opacity: 0.6 } },
          h('span', null, `能力 ${totals.tools} 项 · 已关 ${totals.disabledItems}`),
          h('span', null, `模型 ${totals.models} 项 · 组 ${totals.disabledGroups}`),
        ),
        h('div', { style: { fontSize: '12px', fontWeight: 600, marginTop: '4px' } }, '能力'),
        toolGroups.map(groupRow),
        h('div', { style: { fontSize: '12px', fontWeight: 600, marginTop: '4px' } }, '模型'),
        modelGroups.length === 0
          ? h('div', { style: { fontSize: '11px', opacity: 0.6 } }, '先登录一个账号，模型列表才能拉取。')
          : modelGroups.map(groupRow),
      )
    }

    function Panel() {
      const { data, busy, action, load, login, addAccount, removeAccount, exportAccount, importBundle, exportState, importStateText, saveProxy } = useStatus()
      const [proxyDraft, setProxyDraft] = React.useState(null)
      const shownProxy = proxyDraft ?? data.proxy ?? ''
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '4px 0 12px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' } },
          h('div', null,
            h('div', { style: { fontSize: '13px', fontWeight: 600 } }, 'Lovart 账号'),
            h('div', { style: { fontSize: '11px', opacity: 0.65 } }, '登录会打开系统默认浏览器，请在那个页面选择要授权的 Lovart 账号并点「允许」。'),
          ),
          button(data.loading ? '刷新中…' : '刷新', () => load()),
        ),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
          h('span', { style: { fontSize: '11px', opacity: 0.65 } }, '代理'),
          h('input', {
            value: shownProxy,
            placeholder: 'http://127.0.0.1:7890（留空直连）',
            onChange: (event) => setProxyDraft(event.target.value),
            style: {
              fontSize: '11px',
              padding: '4px 8px',
              borderRadius: '6px',
              border: '1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.3))',
              background: 'transparent',
              color: 'inherit',
              width: '240px',
            },
          }),
          button(busy === 'proxy' ? '保存中…' : '保存', () => saveProxy(shownProxy)),
          h('span', { style: { fontSize: '11px', opacity: 0.55 } }, '只影响 Lovart 流量'),
        ),
        data.error ? h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-text-danger, #e03131)' } }, data.error) : null,
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px' } },
          data.accounts.length === 0 && !data.loading
            ? h('div', { style: { fontSize: '12px', opacity: 0.6 } }, '还没有配置账号，在下面「新增账号」里加一个再登录。')
            : data.accounts.map((account) => h(AccountCard, {
              key: account.id,
              account,
              busy,
              onLogin: login,
              onExport: exportAccount,
              onRemove: removeAccount,
            })),
        ),
        h(AddAccountBox, { onAdd: addAccount, busy }),
        h(SwitchBoardBox, null),
        action && action.kind === 'add'
          ? note(`已新增账号 ${action.id}（${action.label}）${action.saved ? '，并写入插件配置' : '，仅本次会话有效'}。点上面的「登录」去授权。`)
          : null,
        action && action.kind === 'remove'
          ? note(`已移除账号 ${action.id}${action.saved ? '，配置已更新' : ''}，本机令牌已清除。`)
          : null,
        action && action.kind === 'proxy'
          ? note(action.proxy ? `代理已设为 ${action.proxy}，所有 Lovart 请求将走它。` : '代理已清除，改为直连。')
          : null,
        action && action.kind === 'export'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
            note(`已导出账号 ${action.account}：`),
            note(action.bundle),
            note(action.key),
            note('两个文件请分开渠道传输；导入后原机器与这台不要同时刷新登录。'),
          )
          : null,
        action && action.kind === 'import'
          ? note(`已导入账号 ${action.account}，服务 ${action.server} 已挂载。`)
          : null,
        action && action.kind === 'state-export'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
            note('记录已导出：'),
            note(action.path),
            note(`任务 ${action.counts?.tasks ?? 0} 条 · 素材 ${action.counts?.assets ?? 0} 条`),
          )
          : null,
        action && action.kind === 'state-import'
          ? note(`已合并记录：新增任务 ${action.result?.addedTasks ?? 0}、更新 ${action.result?.updatedTasks ?? 0}、新增素材 ${action.result?.addedAssets ?? 0}。`)
          : null,
        h(ImportBox, { onImport: importBundle, busy }),
        h(StateBox, { onExport: exportState, onImport: importStateText, busy }),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          id: 'lovart-accounts',
          key: 'dsh-lovart-mcp',
          order: 10,
        }, Panel))
      },
    }
  },
})