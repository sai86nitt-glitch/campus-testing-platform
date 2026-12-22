import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, KeyRound, Plus, ShieldCheck, UserCheck, UserX } from 'lucide-react';
import { ADMIN_ROLES, LIMITS, type AdminRole } from '../../../../shared/constants';
import { createAdminSchema, patchAdminSchema } from '../../../../shared/schemas';
import type { AdminUser } from '../../../../shared/types';
import {
  Alert,
  Badge,
  Button,
  Dialog,
  DropdownMenu,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  LoadingArea,
  MenuItem,
  MenuSeparator,
  PageHeader,
  PasswordInput,
  RadioGroup,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  useConfirm,
  useToast,
} from '../../components/ui';
import { api, isApiError } from '../../lib/api';
import { formatDate, formatDateTime } from '../../lib/format';
import { errorMessage, focusFirstInvalid, splitApiError, validate, type FieldErrors } from '../../lib/forms';
import { queryKeys } from '../../lib/queryClient';
import { useCurrentAdmin } from '../../lib/session';
import { ROLE_HINTS, ROLE_LABELS } from './roles';

const PASSWORD_HINT = `At least ${LIMITS.passwordMinChars} characters.`;

export default function TeamPage() {
  const { admin } = useCurrentAdmin();
  // The navigation hides this page from other admins; the address still works.
  if (admin.role !== 'owner') {
    return (
      <>
        <PageHeader title="Team" />
        <EmptyState
          title="Only owners can manage the team"
          description="Ask an owner if you need someone added or your role changed."
          action={<Button to="/admin">Go to tests</Button>}
        />
      </>
    );
  }
  return <Team currentAdmin={admin} />;
}

function Team({ currentAdmin }: { currentAdmin: AdminUser }) {
  const [adding, setAdding] = useState(false);
  const [settingPassword, setSettingPassword] = useState<AdminUser | null>(null);
  const team = useQuery({
    queryKey: queryKeys.admins,
    queryFn: ({ signal }) => api('GET /api/admin/admins', { signal }),
    select: (data) => data.admins,
  });

  return (
    <>
      <PageHeader
        title="Team"
        description="People who can sign in to this console."
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>
            Add admin
          </Button>
        }
      />
      {team.data ? (
        <Table label="Team">
          <TableHead>
            <TableRow>
              <Th>Name</Th>
              <Th>Email</Th>
              <Th>Role</Th>
              <Th>Status</Th>
              <Th>Last sign-in</Th>
              <Th>Added</Th>
              <Th tight className="w-13">
                <span className="sr-only">Actions</span>
              </Th>
            </TableRow>
          </TableHead>
          <TableBody>
            {team.data.map((member) => (
              <MemberRow
                key={member.id}
                member={member}
                isSelf={member.id === currentAdmin.id}
                onSetPassword={() => setSettingPassword(member)}
              />
            ))}
          </TableBody>
        </Table>
      ) : team.isError ? (
        <ErrorState title="Could not load the team" error={team.error} onRetry={() => team.refetch()} />
      ) : (
        <LoadingArea label="Loading the team" />
      )}
      {adding && <AddAdminDialog onClose={() => setAdding(false)} />}
      {settingPassword && (
        <SetPasswordDialog member={settingPassword} onClose={() => setSettingPassword(null)} />
      )}
    </>
  );
}

function MemberRow({
  member,
  isSelf,
  onSetPassword,
}: {
  member: AdminUser;
  isSelf: boolean;
  onSetPassword: () => void;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();

  const update = useMutation({
    mutationFn: (body: { role?: AdminRole; isActive?: boolean }) =>
      api('PATCH /api/admin/admins/:id', { params: { id: member.id }, body }),
    onSuccess: ({ admin }) => {
      toast.success(`${admin.name} is ${describe(admin)}`);
    },
    // Includes the conflicts that protect the last owner; the server's message says what to do.
    onError: (error) =>
      toast.error(`Could not change ${member.name}’s access`, { description: errorMessage(error) }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.admins }),
  });

  const nextRole: AdminRole = member.role === 'owner' ? 'admin' : 'owner';

  const changeRole = async () => {
    const promoting = nextRole === 'owner';
    const confirmed = await confirm({
      title: promoting ? `Make ${member.name} an owner?` : `Make ${member.name} an admin?`,
      message: promoting
        ? 'Owners can add and remove people, change roles and set passwords, including yours.'
        : 'They keep access to all tests and results but can no longer manage the team.',
      confirmLabel: promoting ? 'Make owner' : 'Make admin',
    });
    if (confirmed) update.mutate({ role: nextRole });
  };

  const deactivate = async () => {
    const confirmed = await confirm({
      title: `Deactivate ${member.name}?`,
      message:
        'They are signed out at once and cannot sign in again. Their tests and results stay. You can reactivate them later.',
      confirmLabel: 'Deactivate',
      tone: 'danger',
    });
    if (confirmed) update.mutate({ isActive: false });
  };

  const selfHint = isSelf ? 'Another owner has to do this' : undefined;

  return (
    <TableRow>
      <Td className="font-medium whitespace-nowrap">
        {member.name}
        {isSelf && <span className="ml-1.5 font-normal text-ink-muted">(you)</span>}
      </Td>
      <Td className="text-ink-secondary">{member.email}</Td>
      <Td>{ROLE_LABELS[member.role]}</Td>
      <Td>
        <Badge tone={member.isActive ? 'success' : 'neutral'} dot>
          {member.isActive ? 'Active' : 'Deactivated'}
        </Badge>
      </Td>
      <Td className="whitespace-nowrap text-ink-secondary">
        {member.lastLoginAt === null ? 'Never' : formatDateTime(member.lastLoginAt)}
      </Td>
      <Td className="whitespace-nowrap text-ink-secondary">{formatDate(member.createdAt)}</Td>
      <Td tight>
        <DropdownMenu
          align="end"
          trigger={
            <IconButton
              label={`Actions for ${member.name}`}
              tooltip="Actions"
              icon={Ellipsis}
              loading={update.isPending}
            />
          }
        >
          <MenuItem icon={ShieldCheck} onSelect={changeRole} disabled={isSelf} hint={selfHint}>
            {nextRole === 'owner' ? 'Make owner' : 'Make admin'}
          </MenuItem>
          {isSelf ? (
            // Setting it here would sign this session out as well.
            <MenuItem icon={KeyRound} to="/admin/account">
              Change your password
            </MenuItem>
          ) : (
            <MenuItem icon={KeyRound} onSelect={onSetPassword}>
              Set new password
            </MenuItem>
          )}
          <MenuSeparator />
          {member.isActive ? (
            <MenuItem icon={UserX} tone="danger" onSelect={deactivate} disabled={isSelf} hint={selfHint}>
              Deactivate
            </MenuItem>
          ) : (
            <MenuItem icon={UserCheck} onSelect={() => update.mutate({ isActive: true })}>
              Reactivate
            </MenuItem>
          )}
        </DropdownMenu>
      </Td>
    </TableRow>
  );
}

function describe(admin: AdminUser): string {
  if (!admin.isActive) return 'deactivated';
  return admin.role === 'owner' ? 'an active owner' : 'an active admin';
}

function AddAdminDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const body = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'admin' as AdminRole });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => api('POST /api/admin/admins', { body: form }),
    onSuccess: ({ admin }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.admins });
      toast.success(`${admin.name} can now sign in`, {
        description: 'Send them the address, their email and the password.',
      });
      onClose();
    },
    onError: (error) => {
      if (isApiError(error, 'conflict')) setErrors({ email: error.message });
      else applyError(error, Object.keys(form), setErrors, setFormError);
      focusFirstInvalid(body.current);
    },
  });

  const submit = () => {
    const { errors: found } = validate(createAdminSchema, form);
    if (!form.name.trim()) found.name = 'Enter their name';
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) focusFirstInvalid(body.current);
    else create.mutate();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      onSubmit={submit}
      size="md"
      title="Add admin"
      description="No email is sent. Give them the password yourself; they can change it under Account."
      footer={<FormButtons onCancel={onClose} submitLabel="Add admin" pending={create.isPending} />}
    >
      <div ref={body} className="space-y-4">
        {formError && <Alert tone="danger">{formError}</Alert>}
        <Field label="Name" error={errors.name} required>
          <Input
            autoComplete="off"
            maxLength={LIMITS.nameMaxChars}
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </Field>
        <Field label="Email" error={errors.email} required>
          <Input
            type="email"
            autoComplete="off"
            value={form.email}
            onChange={(event) => setForm({ ...form, email: event.target.value })}
          />
        </Field>
        <Field label="Password" hint={PASSWORD_HINT} error={errors.password} required>
          <PasswordInput
            autoComplete="new-password"
            value={form.password}
            onChange={(event) => setForm({ ...form, password: event.target.value })}
          />
        </Field>
        <RadioGroup
          label="Role"
          variant="cards"
          options={[...ADMIN_ROLES].reverse().map((role) => ({
            value: role,
            label: ROLE_LABELS[role],
            hint: ROLE_HINTS[role],
          }))}
          value={form.role}
          onValueChange={(role) => setForm({ ...form, role })}
          error={errors.role}
        />
      </div>
    </Dialog>
  );
}

function SetPasswordDialog({ member, onClose }: { member: AdminUser; onClose: () => void }) {
  const toast = useToast();
  const body = useRef<HTMLDivElement>(null);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => api('PATCH /api/admin/admins/:id', { params: { id: member.id }, body: { password } }),
    onSuccess: () => {
      toast.success(`New password set for ${member.name}`);
      onClose();
    },
    onError: (error) => {
      applyError(error, ['password'], setErrors, setFormError);
      focusFirstInvalid(body.current);
    },
  });

  const submit = () => {
    const { errors: found } = validate(patchAdminSchema, { password });
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) focusFirstInvalid(body.current);
    else save.mutate();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      onSubmit={submit}
      size="sm"
      title={`Set a new password for ${member.name}`}
      description="They are signed out everywhere and need this password to sign in again."
      footer={<FormButtons onCancel={onClose} submitLabel="Set password" pending={save.isPending} />}
    >
      <div ref={body} className="space-y-4">
        {formError && <Alert tone="danger">{formError}</Alert>}
        <Field label="New password" hint={PASSWORD_HINT} error={errors.password} required>
          <PasswordInput
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

function FormButtons({
  onCancel,
  submitLabel,
  pending,
}: {
  onCancel: () => void;
  submitLabel: string;
  pending: boolean;
}) {
  return (
    <>
      <Button onClick={onCancel}>Cancel</Button>
      <Button type="submit" variant="primary" loading={pending}>
        {submitLabel}
      </Button>
    </>
  );
}

function applyError(
  error: unknown,
  fields: string[],
  setErrors: (errors: FieldErrors) => void,
  setFormError: (message: string | null) => void,
) {
  const split = splitApiError(error, fields);
  setErrors(split.fields);
  setFormError(split.message);
}
