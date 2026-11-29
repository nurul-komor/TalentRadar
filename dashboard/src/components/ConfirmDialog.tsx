import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from './Button'

export interface ConfirmOptions {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  destructive?: boolean
}

// Promise-based confirmation. Call `confirm(options)` and await the boolean; render `dialog`
// once in the component tree. Keeps every Settings action behind an explicit, animated,
// theme-aware prompt instead of a native window.confirm (which would clash with the design
// system and block browser automation).
export function useConfirm() {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((value: boolean) => void) | null>(null)

  const confirm = useCallback((options: ConfirmOptions) => {
    setOpts(options)
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve
    })
  }, [])

  const settle = useCallback((result: boolean) => {
    resolver.current?.(result)
    resolver.current = null
    setOpts(null)
  }, [])

  useEffect(() => {
    if (!opts) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') settle(false)
      else if (e.key === 'Enter') settle(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [opts, settle])

  const dialog = opts ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="confirm-overlay absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
        onClick={() => settle(false)}
      />
      <div
        role="alertdialog"
        aria-modal="true"
        className="confirm-panel relative w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-700 dark:bg-slate-900"
      >
        <h2 className="text-base font-semibold text-slate-900 dark:text-white">{opts.title}</h2>
        {opts.message && (
          <p className="mt-2 whitespace-pre-line text-sm text-slate-600 dark:text-slate-300">{opts.message}</p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => settle(false)}>
            {opts.cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            variant="primary"
            className={opts.destructive ? '!bg-red-600 !text-white hover:!bg-red-700' : ''}
            onClick={() => settle(true)}
          >
            {opts.confirmLabel ?? 'Confirm'}
          </Button>
        </div>
      </div>
    </div>
  ) : null

  return { confirm, dialog }
}
