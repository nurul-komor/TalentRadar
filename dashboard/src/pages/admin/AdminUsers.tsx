import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Profile } from '@job-hunter/shared'
import { apiFetch } from '../../api/client'
import { useAuth } from '../../auth/AuthContext'
import { isAdmin } from '../../lib/syncAccess'
import { Button } from '../../components/Button'
import { Checkbox } from '../../components/ui/checkbox'
import { FormError } from '../../components/FormError'
import { Icon } from '../../components/Icon'
import { useScrollReveal } from '../../hooks/useScrollReveal'
import { relativeTimeFromNow, absoluteLocalTime } from '../../lib/relativeTime'

interface UsersResponseBody {
  users: Profile[]
}

type SortKey = 'newest' | 'name'
type FilterKey = 'all' | 'onboarded' | 'cv' | 'admins'

function displayNameFor(user: Profile): string {
  return user.resume?.fullName?.trim() || '—'
}

function initialsFor(user: Profile): string {
  const name = user.resume?.fullName?.trim()
  const source = name && name.length > 0 ? name : user.email
  const parts = source.split(/[\s@._-]+/).filter(Boolean)
  const letters = (parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')
  return (letters || source[0] || '?').toUpperCase()
}

function hasCv(user: Profile): boolean {
  return Boolean(user.cvText || user.cvFileUrl)
}

function isOnboarded(user: Profile): boolean {
  return Boolean(user.onboardingCompletedAt)
}

export function AdminUsersPage() {
  const { email: currentEmail, login } = useAuth()
  const navigate = useNavigate()
  const [users, setUsers] = useState<Profile[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [impersonatingId, setImpersonatingId] = useState<string | null>(null)
  const [confirmTargets, setConfirmTargets] = useState<Profile[] | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortKey>('newest')
  const [filter, setFilter] = useState<FilterKey>('all')

  const revealRef = useScrollReveal<HTMLDivElement>({ selector: '.jt-table tbody tr', y: 16, stagger: 0.035 })

  useEffect(() => {
    apiFetch('/admin/users')
      .then(async (res) => {
        if (!res.ok) {
          setError('Failed to load users.')
          return
        }
        const data: UsersResponseBody = await res.json()
        setUsers(data.users)
      })
      .catch(() => setError('Failed to load users.'))
  }, [])

  async function handleImpersonate(userId: string) {
    setError(null)
    setImpersonatingId(userId)
    try {
      const res = await apiFetch(`/admin/users/${userId}/impersonate`, { method: 'POST' })
      if (!res.ok) {
        setError('Could not log in as that user.')
        return
      }
      const { token } = (await res.json()) as { token: string }
      login(token)
      navigate('/dashboard')
    } catch {
      setError('Could not reach the server.')
    } finally {
      setImpersonatingId(null)
    }
  }

  // A user can be deleted unless it's the current admin's own account or another admin account.
  function canDelete(user: Profile): boolean {
    return Boolean(user._id) && user.email !== currentEmail && !isAdmin(user.email)
  }

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function handleConfirmDelete() {
    const targets = confirmTargets
    if (!targets || targets.length === 0) return
    const ids = targets.map((u) => u._id).filter((id): id is string => Boolean(id))
    setError(null)
    setDeleting(true)
    try {
      const res = await apiFetch('/admin/users/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null
        setError(data?.error ? `Could not delete: ${data.error}.` : 'Could not delete the selected users.')
        return
      }
      const { deleted, skipped } = (await res.json()) as {
        deleted: string[]
        skipped: Array<{ id: string; reason: string }>
      }
      const removed = new Set(deleted)
      setUsers((prev) => (prev ? prev.filter((u) => !u._id || !removed.has(u._id)) : prev))
      setSelected((prev) => {
        const next = new Set(prev)
        removed.forEach((id) => next.delete(id))
        return next
      })
      if (skipped.length > 0) {
        setError(`Deleted ${deleted.length}; skipped ${skipped.length} (${skipped[0].reason}).`)
      }
      setConfirmTargets(null)
    } catch {
      setError('Could not reach the server.')
    } finally {
      setDeleting(false)
    }
  }

  const counts = useMemo(() => {
    const list = users ?? []
    return {
      all: list.length,
      onboarded: list.filter(isOnboarded).length,
      cv: list.filter(hasCv).length,
      admins: list.filter((u) => isAdmin(u.email)).length,
    }
  }, [users])

  const filtered = useMemo(() => {
    let list = users ?? []
    if (filter === 'onboarded') list = list.filter(isOnboarded)
    else if (filter === 'cv') list = list.filter(hasCv)
    else if (filter === 'admins') list = list.filter((u) => isAdmin(u.email))

    const query = search.trim().toLowerCase()
    if (query) {
      list = list.filter(
        (u) =>
          u.email.toLowerCase().includes(query) ||
          (u.resume?.fullName ?? '').toLowerCase().includes(query),
      )
    }

    const sorted = [...list]
    if (sort === 'name') {
      sorted.sort((a, b) => displayNameFor(a).localeCompare(displayNameFor(b)))
    } else {
      sorted.sort((a, b) => {
        const at = a.createdAt ? new Date(a.createdAt).getTime() : 0
        const bt = b.createdAt ? new Date(b.createdAt).getTime() : 0
        return bt - at
      })
    }
    return sorted
  }, [users, filter, search, sort])

  // Selection is driven off the currently visible, deletable rows. The header checkbox toggles
  // all of them; the bulk bar acts on everything selected (across filters).
  const selectableFiltered = filtered.filter(canDelete)
  const allFilteredSelected =
    selectableFiltered.length > 0 && selectableFiltered.every((u) => selected.has(u._id!))
  const someFilteredSelected = selectableFiltered.some((u) => selected.has(u._id!))
  const selectedTargets = (users ?? []).filter((u) => u._id && selected.has(u._id))

  function toggleSelectAll() {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allFilteredSelected) selectableFiltered.forEach((u) => next.delete(u._id!))
      else selectableFiltered.forEach((u) => next.add(u._id!))
      return next
    })
  }

  const FILTERS: Array<{ key: FilterKey; label: string; count: number }> = [
    { key: 'all', label: 'All', count: counts.all },
    { key: 'onboarded', label: 'Onboarded', count: counts.onboarded },
    { key: 'cv', label: 'Has CV', count: counts.cv },
    { key: 'admins', label: 'Admins', count: counts.admins },
  ]

  return (
    <>
      <header className="page-head">
        <div className="wrap">
          <div className="kicker">Admin</div>
          <h1>Users</h1>
          <p>Browse registered accounts and log in as a user to debug their session.</p>
        </div>
      </header>

      <section className="pt-0 pb-24">
        <div className="wrap">
          {error && (
            <div className="mb-4">
              <FormError message={error} />
            </div>
          )}

          {/* Toolbar: search · sort */}
          <div className="flex items-center gap-3.5 flex-wrap mt-7">
            <div className="jt-search">
              <Icon name="search-outline" />
              <input
                type="text"
                placeholder="Search by name or email…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <div className="jt-viewtoggle" role="tablist" aria-label="Sort">
              <button
                type="button"
                role="tab"
                aria-selected={sort === 'newest'}
                className={sort === 'newest' ? 'on' : ''}
                onClick={() => setSort('newest')}
              >
                <Icon name="time-outline" /> Newest
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sort === 'name'}
                className={sort === 'name' ? 'on' : ''}
                onClick={() => setSort('name')}
              >
                <Icon name="person-outline" /> Name
              </button>
            </div>
          </div>

          {/* Stat row doubles as a filter */}
          <div className="flex gap-2.5 mt-5 overflow-x-auto pb-1">
            {FILTERS.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`jt-stat${filter === item.key ? ' on' : ''}`}
                onClick={() => setFilter(item.key)}
              >
                <div className="n tabular-nums">{users === null ? '—' : item.count}</div>
                <div className="l">{item.label}</div>
              </button>
            ))}
          </div>

          {selected.size > 0 && (
            <div className="jt-bulkbar">
              <span className="jt-bulkbar-count">
                <b>{selected.size}</b> selected
              </span>
              <span style={{ display: 'inline-flex', gap: 8 }}>
                <Button
                  variant="ghost"
                  size="default"
                  className="btn-sm"
                  onClick={() => setSelected(new Set())}
                >
                  Clear
                </Button>
                <Button
                  variant="ghost"
                  size="default"
                  className="btn-sm aj-danger inline-flex items-center gap-1.5"
                  onClick={() => setConfirmTargets(selectedTargets)}
                >
                  <Icon name="trash-outline" size={16} />
                  Delete selected
                </Button>
              </span>
            </div>
          )}

          {users === null && !error ? (
            <div className="jt-table-wrap">
              <table className="jt-table">
                <tbody>
                  {Array.from({ length: 5 }).map((_, index) => (
                    <tr key={index}>
                      <td style={{ width: 44 }}>
                        <span className="sk" style={{ width: 16, height: 16, borderRadius: 4 }} />
                      </td>
                      <td>
                        <div className="jt-cell-co">
                          <span className="sk" style={{ width: 36, height: 36, borderRadius: '50%' }} />
                          <span style={{ display: 'grid', gap: 6 }}>
                            <span className="sk" style={{ width: 160, height: 12 }} />
                            <span className="sk" style={{ width: 110, height: 10 }} />
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className="sk" style={{ width: 120, height: 12 }} />
                      </td>
                      <td>
                        <span className="sk" style={{ width: 90, height: 12 }} />
                      </td>
                      <td>
                        <span className="sk" style={{ width: 80, height: 12 }} />
                      </td>
                      <td>
                        <span className="sk" style={{ width: 110, height: 30, borderRadius: 10, marginLeft: 'auto' }} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : filtered.length === 0 ? (
            <p className="saved-empty">
              <b>No users match</b>
              {search ? `No accounts match "${search}".` : 'No accounts in this view yet.'}
            </p>
          ) : (
            <div className="jt-table-wrap" ref={revealRef}>
              <table className="jt-table">
                <thead>
                  <tr>
                    <th style={{ width: 44 }}>
                      <Checkbox
                        checked={allFilteredSelected}
                        indeterminate={!allFilteredSelected && someFilteredSelected}
                        onCheckedChange={toggleSelectAll}
                        disabled={selectableFiltered.length === 0}
                        aria-label="Select all users"
                      />
                    </th>
                    <th>User</th>
                    <th>Status</th>
                    <th>Registered</th>
                    <th>Last active</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((user) => {
                    const isSelf = user.email === currentEmail
                    const busy = impersonatingId === user._id
                    const admin = isAdmin(user.email)
                    const selectable = canDelete(user)
                    const checked = Boolean(user._id && selected.has(user._id))
                    return (
                      <tr key={user._id ?? user.email} className={checked ? 'is-selected' : ''}>
                        <td style={{ width: 44 }}>
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => user._id && toggleSelected(user._id)}
                            disabled={!selectable}
                            aria-label={`Select ${user.email}`}
                          />
                        </td>
                        <td>
                          <div className="jt-cell-co">
                            <span className="avatar" aria-hidden="true">
                              {initialsFor(user)}
                            </span>
                            <span>
                              <b>{displayNameFor(user)}</b>
                              <small style={{ display: 'block' }}>{user.email}</small>
                            </span>
                          </div>
                        </td>
                        <td>
                          <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                            {admin && <span className="pill mono">Admin</span>}
                            {isOnboarded(user) && <span className="pill">Onboarded</span>}
                            {hasCv(user) && <span className="pill">CV</span>}
                            {!admin && !isOnboarded(user) && !hasCv(user) && (
                              <span className="pill" style={{ opacity: 0.6 }}>
                                New
                              </span>
                            )}
                          </span>
                        </td>
                        <td>
                          {user.createdAt ? (
                            <span title={absoluteLocalTime(user.createdAt)}>
                              {relativeTimeFromNow(user.createdAt)}
                            </span>
                          ) : (
                            'never'
                          )}
                        </td>
                        <td>
                          {user.lastActiveAt ? (
                            <span title={absoluteLocalTime(user.lastActiveAt)}>
                              {relativeTimeFromNow(user.lastActiveAt)}
                            </span>
                          ) : (
                            <span style={{ color: 'var(--muted-text)' }}>Never</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <span style={{ display: 'inline-flex', gap: 8, justifyContent: 'flex-end' }}>
                            <Button
                              variant="ghost"
                              size="default"
                              className="btn-sm inline-flex items-center gap-1.5"
                              disabled={isSelf || busy || impersonatingId !== null || !user._id}
                              onClick={() => user._id && handleImpersonate(user._id)}
                              title={isSelf ? "That's you" : 'Log in as this user'}
                            >
                              <Icon name="enter-outline" size={16} />
                              {isSelf ? 'You' : busy ? 'Logging in…' : 'Login as user'}
                            </Button>
                            <Button
                              variant="ghost"
                              size="default"
                              className="btn-sm aj-danger inline-flex items-center gap-1.5"
                              disabled={isSelf || admin || deleting || !user._id}
                              onClick={() => setConfirmTargets([user])}
                              title={
                                isSelf
                                  ? "You can't delete yourself"
                                  : admin
                                    ? "Admin accounts can't be deleted here"
                                    : 'Delete this user'
                              }
                            >
                              <Icon name="trash-outline" size={16} />
                              Delete
                            </Button>
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {confirmTargets && confirmTargets.length > 0 && (
        <div
          className="jt-overlay"
          onClick={() => !deleting && setConfirmTargets(null)}
          style={{ alignItems: 'center', justifyContent: 'center' }}
        >
          <div
            className="jt-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-user-title"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !deleting) setConfirmTargets(null)
            }}
          >
            <div className="jt-drawer-h">
              <h2 id="delete-user-title">
                {confirmTargets.length === 1 ? 'Delete user' : `Delete ${confirmTargets.length} users`}
              </h2>
              <button
                type="button"
                className="jt-icon-btn"
                onClick={() => setConfirmTargets(null)}
                disabled={deleting}
                aria-label="Close"
              >
                <Icon name="close-outline" />
              </button>
            </div>
            <div className="jt-modal-body">
              <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
                <span
                  aria-hidden="true"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 40,
                    height: 40,
                    borderRadius: 12,
                    background: 'var(--surface-2)',
                    color: 'var(--destructive)',
                    flexShrink: 0,
                  }}
                >
                  <Icon name="alert-circle-outline" size={22} />
                </span>
                <div style={{ fontSize: 14, color: 'var(--fg-2)', lineHeight: 1.6, minWidth: 0 }}>
                  {confirmTargets.length === 1 ? (
                    <>
                      <p style={{ color: 'var(--fg)', fontWeight: 600, marginBottom: 6 }}>
                        Permanently delete{' '}
                        {displayNameFor(confirmTargets[0]) !== '—'
                          ? displayNameFor(confirmTargets[0])
                          : confirmTargets[0].email}
                        ?
                      </p>
                      <p>
                        This removes the account <b>{confirmTargets[0].email}</b> and everything it
                        owns — saved jobs, applications, generated materials, and uploaded CV. This
                        action can&apos;t be undone.
                      </p>
                    </>
                  ) : (
                    <>
                      <p style={{ color: 'var(--fg)', fontWeight: 600, marginBottom: 6 }}>
                        Permanently delete {confirmTargets.length} user accounts?
                      </p>
                      <p style={{ marginBottom: 10 }}>
                        This removes each account and everything it owns — saved jobs, applications,
                        generated materials, and uploaded CVs. This action can&apos;t be undone.
                      </p>
                      <ul
                        style={{
                          maxHeight: 140,
                          overflowY: 'auto',
                          margin: 0,
                          paddingLeft: 18,
                          listStyle: 'disc',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                        }}
                      >
                        {confirmTargets.map((u) => (
                          <li key={u._id ?? u.email}>{u.email}</li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2.5 py-4 px-6 border-t border-line" style={{ justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setConfirmTargets(null)} disabled={deleting}>
                Cancel
              </Button>
              <Button
                variant="ghost"
                className="btn-danger inline-flex items-center gap-1.5"
                onClick={handleConfirmDelete}
                disabled={deleting}
              >
                <Icon name="trash-outline" size={16} />
                {deleting
                  ? 'Deleting…'
                  : confirmTargets.length === 1
                    ? 'Delete user'
                    : `Delete ${confirmTargets.length} users`}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
