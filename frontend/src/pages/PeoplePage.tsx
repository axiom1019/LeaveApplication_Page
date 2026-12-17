import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { DivisionDto, EmployeeDto } from '@shared/api';
import { ROLES, ROLE_LABELS, WORK_SCHEDULES, WORK_SCHEDULE_INFO, type PersonSchedule, type Role } from '@shared/constants';
import { api, errorText, fieldErrors } from '../api/client';
import { Field, Loading, Modal, useLoad, useToast, DivisionTag } from '../components/ui';
import { useSession } from '../session';

/** HR registers every user here: govmail, personal Google/email addresses for staff without govmail, and COS. */
export function PeoplePage() {
  const people = useLoad(() => api('api_listEmployees'));
  const divisions = useLoad(() => api('api_listDivisions'));
  const [edit, setEdit] = useState<EmployeeDto | 'new' | null>(null);
  const [toggling, setToggling] = useState<EmployeeDto | null>(null);
  const [removing, setRemoving] = useState<EmployeeDto | null>(null);
  const me = useSession().me.employee;
  const [q, setQ] = useState('');
  const [showRemoved, setShowRemoved] = useState(false);
  const removedCount = (people.data ?? []).filter((p) => p.removed).length;
  const shown = (people.data ?? [])
    .filter((p) => showRemoved || !p.removed)
    .filter((p) => !q || `${p.fullName} ${p.email} ${p.divisionName} ${p.divisionCode}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <div className="page-head">
        <div>
          <h1>People</h1>
          <p>Only addresses registered here can sign in. Use the person's govmail, or the personal email they give for staff without govmail and COS staff.</p>
        </div>
        <button className="btn primary" onClick={() => setEdit('new')}>
          <Plus size={16} aria-hidden />
          Register a person
        </button>
      </div>
      <div className="filters">
        <input type="text" placeholder="Search name, email or division" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" />
        {removedCount > 0 && (
          <label className="check">
            <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} />
            Show removed ({removedCount})
          </label>
        )}
      </div>
      <div className="card table-wrap">
        {people.data ? (
          <table className="grid">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Division · position</th>
                <th>Type</th>
                <th>Roles</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.employeeId} style={p.isActive ? undefined : { opacity: 0.55 }}>
                  <td>
                    <b>{p.fullName}</b>
                    {p.removed ? <div className="small muted">Removed</div> : !p.isActive && <div className="small muted">Inactive</div>}
                  </td>
                  <td className="small">{p.email}</td>
                  <td className="small">
                    <DivisionTag code={p.divisionCode} name={p.divisionName} />
                    <div className="muted">{p.position}</div>
                  </td>
                  <td className="small">{p.employmentType === 'COS' ? 'COS' : 'Regular'}</td>
                  <td className="small">{p.roles.map((r) => ROLE_LABELS[r]).join(', ') || '—'}</td>
                  <td>
                    <div className="actions" style={{ flexWrap: 'nowrap' }}>
                      {p.removed ? (
                        <button className="btn" onClick={() => setRemoving(p)} aria-label={`Restore ${p.fullName}`}>
                          Restore
                        </button>
                      ) : (
                        <>
                          <button className="btn" onClick={() => setEdit(p)}>
                            Edit
                          </button>
                          {p.employeeId !== me.employeeId && (
                            <button className="btn" onClick={() => setToggling(p)} aria-label={`${p.isActive ? 'Deactivate' : 'Activate'} ${p.fullName}`}>
                              {p.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          )}
                          {p.employeeId !== me.employeeId && !p.roles.includes('ADMIN') && (
                            <button className="btn" onClick={() => setRemoving(p)} aria-label={`Remove ${p.fullName}`}>
                              Remove
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Loading error={people.error} />
        )}
      </div>
      {removing && (
        <RemoveAccount
          person={removing}
          onClose={() => setRemoving(null)}
          onSaved={() => {
            setRemoving(null);
            people.reload();
          }}
        />
      )}
      {toggling && (
        <ToggleActive
          person={toggling}
          onClose={() => setToggling(null)}
          onSaved={() => {
            setToggling(null);
            people.reload();
          }}
        />
      )}
      {edit && divisions.data && (
        <EmployeeForm
          person={edit === 'new' ? null : edit}
          divisions={divisions.data}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            people.reload();
          }}
        />
      )}
    </>
  );
}

/** Confirms switching an account on or off. Inactive people cannot sign in; their applications and history stay. */
function ToggleActive(props: { person: EmployeeDto; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const p = props.person;
  const activate = !p.isActive;
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('api_saveEmployee', {
        employeeId: p.employeeId,
        version: p.version,
        email: p.email,
        lastName: p.lastName,
        firstName: p.firstName,
        middleName: p.middleName || undefined,
        divisionId: p.divisionId,
        position: p.position,
        salary: p.salary || undefined,
        employmentType: p.employmentType,
        soloParent: p.soloParent,
        workSchedule: p.workSchedule,
        roles: p.roles,
        isActive: activate,
      });
      toast(activate ? `${p.fullName} can sign in again.` : `${p.fullName} is deactivated.`);
      props.onSaved();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={activate ? 'Activate account?' : 'Deactivate account?'}
      narrow
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button type="button" className={`btn ${activate ? 'primary' : 'danger'}`} disabled={busy} onClick={() => void go()}>
            {busy ? 'Saving…' : activate ? 'Activate' : 'Deactivate'}
          </button>
        </>
      }
    >
      <p>
        <b>{p.fullName}</b> ({p.email})
      </p>
      <p style={{ marginTop: 12 }}>
        {activate
          ? 'They will be able to sign in and file leave again.'
          : 'They will be signed out and can no longer sign in or file leave. Their applications, leave credits and history are kept, and you can activate the account again at any time.'}
      </p>
      {err && (
        <div className="form-err" role="alert" style={{ marginTop: 12 }}>
          {err}
        </div>
      )}
    </Modal>
  );
}

/** Confirms removing an account (soft delete) or restoring a removed one. */
function RemoveAccount(props: { person: EmployeeDto; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const p = props.person;
  const restore = p.removed;
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('api_removeEmployee', { employeeId: p.employeeId, restore });
      toast(restore ? `${p.fullName} is back and can sign in again.` : `${p.fullName} was removed.`);
      props.onSaved();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={restore ? 'Restore account?' : 'Remove account?'}
      narrow
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button type="button" className={`btn ${restore ? 'primary' : 'danger'}`} disabled={busy} onClick={() => void go()}>
            {busy ? 'Saving…' : restore ? 'Restore' : 'Remove'}
          </button>
        </>
      }
    >
      <p>
        <b>{p.fullName}</b> ({p.email})
      </p>
      <p style={{ marginTop: 12 }}>
        {restore
          ? 'The account comes back as active: they can sign in again and show up in lists.'
          : 'Use this for a duplicate or someone who has left. They can no longer sign in, and they disappear from People, leave credits and every list. Nothing is deleted: their applications, credits, DTR and history are kept, and you can restore the account with "Show removed".'}
      </p>
      {err && (
        <div className="form-err" role="alert" style={{ marginTop: 12 }}>
          {err}
        </div>
      )}
    </Modal>
  );
}

function EmployeeForm(props: { person: EmployeeDto | null; divisions: DivisionDto[]; onClose: () => void; onSaved: () => void }) {
  const { has } = useSession();
  const toast = useToast();
  const p = props.person;
  const [f, setF] = useState({
    email: p?.email ?? '',
    lastName: p?.lastName ?? '',
    firstName: p?.firstName ?? '',
    middleName: p?.middleName ?? '',
    divisionId: p?.divisionId ?? '',
    position: p?.position ?? '',
    salary: p?.salary ?? '',
    employmentType: p?.employmentType ?? 'REGULAR',
    soloParent: p?.soloParent ?? false,
    workSchedule: p?.workSchedule ?? 'STANDARD',
    roles: p?.roles ?? ([] as Role[]),
    isActive: p?.isActive ?? true,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const isAdmin = has('ADMIN');

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('api_saveEmployee', { ...f, employeeId: p?.employeeId, version: p?.version, middleName: f.middleName || undefined, salary: f.salary || undefined });
      toast(p ? 'Saved.' : `${f.firstName} ${f.lastName} can now sign in.`);
      props.onSaved();
    } catch (e) {
      setErrors(fieldErrors(e));
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const text = (k: keyof typeof f, label: string, hint?: string) => (
    <Field label={label} error={errors[k]} hint={hint}>
      <input type="text" value={String(f[k])} onChange={(e) => set({ [k]: e.target.value })} />
    </Field>
  );

  return (
    <Modal
      title={p ? `Edit ${p.fullName}` : 'Register a person'}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={save} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      {err && <div className="form-err">{err}</div>}
      <Field label="Email they sign in with" error={errors.email} hint="govmail (dhsud.gov.ph) signs in through Google. Any other address gets a sign-in code by email.">
        <input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} />
      </Field>
      <div className="cols-2">
        {text('lastName', 'Last name')}
        {text('firstName', 'First name')}
        {text('middleName', 'Middle name')}
        <Field label="Employment" error={errors.employmentType}>
          <select value={f.employmentType} onChange={(e) => set({ employmentType: e.target.value as 'REGULAR' | 'COS' })}>
            <option value="REGULAR">Regular</option>
            <option value="COS">Contract of service (COS)</option>
          </select>
        </Field>
        <Field label="Division" error={errors.divisionId}>
          <select value={f.divisionId} onChange={(e) => set({ divisionId: e.target.value })}>
            <option value="">Choose…</option>
            {props.divisions.map((d) => (
              <option key={d.divisionId} value={d.divisionId}>
                {d.name}
              </option>
            ))}
          </select>
        </Field>
        {text('position', 'Position')}
        {text('salary', 'Salary', 'As printed on item 5 of the form')}
        <Field label="Usual work schedule" error={errors.workSchedule} hint="Week-by-week changes go under Work schedules. Compressed: a leave day takes 1.25 of VL/SL, a half day 0.625.">
          <select value={f.workSchedule} onChange={(e) => set({ workSchedule: e.target.value as PersonSchedule })}>
            {WORK_SCHEDULES.map((w) => (
              <option key={w} value={w}>
                {WORK_SCHEDULE_INFO[w].label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {f.employmentType === 'REGULAR' && (
        <label className="choice" style={{ marginBottom: 14 }}>
          <input type="checkbox" checked={f.soloParent} onChange={(e) => set({ soloParent: e.target.checked })} />
          <span>
            Solo parent
            <small>Gets 7 days of solo parent leave a year (RA 8972). Tick only with a valid Solo Parent ID on file.</small>
          </span>
        </label>
      )}
      <div className="section-title">Roles</div>
      <p className="small muted" style={{ marginBottom: 8 }}>
        Everyone can file their own leave. The Division Chief signs for the division they are set as chief of (Settings → Divisions).
      </p>
      <div className="type-grid">
        {ROLES.filter((r) => r !== 'DIVISION_CHIEF' && r !== 'ADMIN').map((r) => {
          const locked = r === 'HR' && !isAdmin;
          return (
            <label key={r} className="choice" style={locked ? { opacity: 0.6 } : undefined}>
              <input
                type="checkbox"
                disabled={locked}
                checked={f.roles.includes(r)}
                onChange={(e) => set({ roles: e.target.checked ? [...f.roles, r] : f.roles.filter((x) => x !== r) })}
              />
              <span>
                {ROLE_LABELS[r]}
                {locked && <small>Only the administrator can change this.</small>}
              </span>
            </label>
          );
        })}
      </div>
      <label className="choice" style={{ marginTop: 14 }}>
        <input type="checkbox" checked={f.isActive} onChange={(e) => set({ isActive: e.target.checked })} />
        <span>
          Active
          <small>Untick when the person leaves the office. They can no longer sign in, and their records stay.</small>
        </span>
      </label>
    </Modal>
  );
}
