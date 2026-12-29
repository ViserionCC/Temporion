import { useState } from 'react';
import { Link, useNavigate } from '@/lib/router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from '@/lib/zod';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Alert } from '@/components/ui/alert';
import { useAuth } from '@/providers/AuthProvider';
import { ApiError, errorMessage } from '@/lib/api';
import { emailSchema, newPasswordSchema, usernameSchema } from '@/lib/validation';
import { AuthLayout } from './AuthLayout';

const schema = z
  .object({
    username: usernameSchema,
    email: emailSchema,
    password: newPasswordSchema,
    passwordConfirm: z.string(),
  })
  .refine((v) => v.password === v.passwordConfirm, { path: ['passwordConfirm'], message: 'Passwörter stimmen nicht überein.' });
type FormValues = z.infer<typeof schema>;

export function RegisterPage() {
  const { register: registerUser, status } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<{ message: string; details: string[] } | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { username: '', email: '', password: '', passwordConfirm: '' },
  });

  const allowed = !!status && (status.setupRequired || status.registrationEnabled);

  const onSubmit = async (values: FormValues) => {
    setError(null);
    try {
      const user = await registerUser(values);
      toast.success(user.role === 'admin' ? 'Konto angelegt – Sie sind Administrator.' : 'Konto angelegt.');
      navigate('/', { replace: true });
    } catch (e) {
      setError({ message: errorMessage(e, 'Registrierung fehlgeschlagen.'), details: e instanceof ApiError ? e.detailMessages : [] });
    }
  };

  if (!allowed) {
    return (
      <AuthLayout title="Registrierung" footer={<Link className="font-medium text-accent-text hover:underline" to="/login">Zur Anmeldung</Link>}>
        <Alert variant="info" title="Registrierung deaktiviert">
          Neue Konten können derzeit nicht selbst angelegt werden. Bitte wenden Sie sich an Ihre Administration.
        </Alert>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={status?.setupRequired ? 'Ersteinrichtung' : 'Konto erstellen'}
      description={status?.setupRequired ? 'Legen Sie das erste Benutzerkonto an.' : 'Registrieren Sie sich für die Zeiterfassung.'}
      footer={<>Bereits registriert? <Link className="font-medium text-accent-text hover:underline" to="/login">Anmelden</Link></>}
    >
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        {status?.setupRequired && (
          <Alert variant="info" title="Sie werden Administrator">
            Das erste registrierte Konto erhält Administratorrechte. Danach ist die Registrierung standardmäßig deaktiviert.
          </Alert>
        )}
        {error && (
          <Alert variant="danger" title={error.message}>
            {error.details.length > 0 && <ul className="list-disc pl-4">{error.details.map((d) => <li key={d}>{d}</li>)}</ul>}
          </Alert>
        )}
        <Field label="Benutzername" htmlFor="username" error={errors.username?.message}>
          <Input id="username" autoComplete="username" autoFocus aria-invalid={!!errors.username} {...register('username')} />
        </Field>
        <Field label="E-Mail" htmlFor="email" error={errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" aria-invalid={!!errors.email} {...register('email')} />
        </Field>
        <Field label="Passwort" htmlFor="password" error={errors.password?.message} hint="Mindestens 10 Zeichen. Eine Passphrase ist sicher und gut zu merken.">
          <Input id="password" type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...register('password')} />
        </Field>
        <Field label="Passwort bestätigen" htmlFor="passwordConfirm" error={errors.passwordConfirm?.message}>
          <Input id="passwordConfirm" type="password" autoComplete="new-password" aria-invalid={!!errors.passwordConfirm} {...register('passwordConfirm')} />
        </Field>
        <Button type="submit" className="w-full" loading={isSubmitting}>Konto erstellen</Button>
      </form>
    </AuthLayout>
  );
}
