import { useState } from 'react';
import { Link, useLocation, useNavigate } from '@/lib/router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from '@/lib/zod';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { Alert } from '@/components/ui/alert';
import { useAuth } from '@/providers/AuthProvider';
import { errorMessage } from '@/lib/api';
import { AuthLayout } from './AuthLayout';

const schema = z.object({
  username: z.string().trim().min(1, 'Bitte Benutzernamen eingeben.'),
  password: z.string().min(1, 'Bitte Passwort eingeben.'),
});
type FormValues = z.infer<typeof schema>;
type Method = 'local' | 'ldap' | 'ad';

export function LoginPage() {
  const { login, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const methods: Array<{ value: Method; label: string }> = [{ value: 'local', label: 'Lokal' }];
  if (status?.ldapEnabled) methods.push({ value: 'ldap', label: 'LDAP' });
  if (status?.adEnabled) methods.push({ value: 'ad', label: 'Active Directory' });
  const [method, setMethod] = useState<Method>('local');

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { username: '', password: '' },
  });

  const onSubmit = async (values: FormValues) => {
    setError(null);
    try {
      const user = await login({ ...values, method });
      toast.success(`Willkommen, ${user.username}!`);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from.startsWith('/') && from !== '/login' ? from : '/', { replace: true });
    } catch (e) {
      setError(errorMessage(e, 'Anmeldung fehlgeschlagen.'));
    }
  };

  return (
    <AuthLayout
      title="Anmelden"
      description="Melden Sie sich an, um Ihre Arbeitszeiten zu erfassen."
      footer={
        status?.setupRequired ? (
          <>Noch kein Konto vorhanden? <Link className="font-medium text-accent-text hover:underline" to="/register">Ersteinrichtung starten</Link></>
        ) : status?.registrationEnabled ? (
          <>Noch kein Konto? <Link className="font-medium text-accent-text hover:underline" to="/register">Registrieren</Link></>
        ) : null
      }
    >
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        {methods.length > 1 && (
          <div className="space-y-1.5">
            <p className="text-[13px] font-medium">Anmeldemethode</p>
            <Segmented aria-label="Anmeldemethode" value={method} onChange={setMethod} options={methods} className="w-full [&>button]:flex-1 [&>button]:justify-center" />
          </div>
        )}
        {error && <Alert variant="danger">{error}</Alert>}
        <Field label="Benutzername" htmlFor="username" error={errors.username?.message}>
          <Input id="username" autoComplete="username" autoFocus aria-invalid={!!errors.username} {...register('username')} />
        </Field>
        <Field label="Passwort" htmlFor="password" error={errors.password?.message}>
          <Input id="password" type="password" autoComplete="current-password" aria-invalid={!!errors.password} {...register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={isSubmitting}>Anmelden</Button>
      </form>
    </AuthLayout>
  );
}
