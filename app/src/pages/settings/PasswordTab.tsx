import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from '@/lib/zod';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Alert } from '@/components/ui/alert';
import { useAuth } from '@/providers/AuthProvider';
import { useChangePassword } from '@/hooks/useSettings';
import { ApiError, errorMessage } from '@/lib/api';
import { newPasswordSchema } from '@/lib/validation';

const schema = z
  .object({
    currentPassword: z.string().min(1, 'Bitte aktuelles Passwort eingeben.'),
    newPassword: newPasswordSchema,
    newPasswordConfirm: z.string(),
  })
  .refine((v) => v.newPassword === v.newPasswordConfirm, { path: ['newPasswordConfirm'], message: 'Passwörter stimmen nicht überein.' })
  .refine((v) => v.newPassword !== v.currentPassword, { path: ['newPassword'], message: 'Das neue Passwort muss sich vom aktuellen unterscheiden.' });
type Values = z.infer<typeof schema>;

export function PasswordTab() {
  const { user } = useAuth();
  const mut = useChangePassword();
  const { register, handleSubmit, reset, formState: { errors } } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { currentPassword: '', newPassword: '', newPasswordConfirm: '' },
  });

  if (user && user.authSource !== 'local') {
    return (
      <div className="max-w-2xl">
        <Alert variant="info" title="Passwort wird extern verwaltet">
          Ihr Konto meldet sich über {user.authSource === 'ad' ? 'Active Directory' : 'LDAP'} an. Ändern Sie Ihr Passwort bitte dort.
        </Alert>
      </div>
    );
  }

  const onSubmit = (v: Values) =>
    mut.mutate(v, {
      onSuccess: () => {
        toast.success('Passwort geändert', { description: 'Andere Sitzungen wurden abgemeldet.' });
        reset();
      },
      onError: (e) => toast.error('Passwort konnte nicht geändert werden', { description: errorMessage(e) }),
    });

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="max-w-2xl">
      <Card>
        <CardHeader title="Passwort ändern" description="Nach der Änderung werden alle anderen Sitzungen beendet." />
        <CardContent className="space-y-4">
          {/* Verstecktes Benutzername-Feld für Passwortmanager */}
          <input type="text" autoComplete="username" value={user?.username ?? ''} readOnly hidden />
          <Field label="Aktuelles Passwort" htmlFor="pw-current" error={errors.currentPassword?.message}>
            <Input id="pw-current" type="password" autoComplete="current-password" aria-invalid={!!errors.currentPassword} {...register('currentPassword')} />
          </Field>
          <Field label="Neues Passwort" htmlFor="pw-new" error={errors.newPassword?.message} hint="Mindestens 10 Zeichen.">
            <Input id="pw-new" type="password" autoComplete="new-password" aria-invalid={!!errors.newPassword} {...register('newPassword')} />
          </Field>
          <Field label="Neues Passwort bestätigen" htmlFor="pw-confirm" error={errors.newPasswordConfirm?.message}>
            <Input id="pw-confirm" type="password" autoComplete="new-password" aria-invalid={!!errors.newPasswordConfirm} {...register('newPasswordConfirm')} />
          </Field>
          {mut.error && (
            <Alert variant="danger" title={errorMessage(mut.error)}>
              {mut.error instanceof ApiError && mut.error.detailMessages.length > 0 && (
                <ul className="list-disc pl-4">{mut.error.detailMessages.map((m) => <li key={m}>{m}</li>)}</ul>
              )}
            </Alert>
          )}
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={mut.isPending}>Passwort ändern</Button>
        </CardFooter>
      </Card>
    </form>
  );
}
