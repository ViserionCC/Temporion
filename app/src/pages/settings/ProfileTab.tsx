import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from '@/lib/zod';
import { toast } from 'sonner';
import { ROLE_LABELS } from '@azb/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { useAuth } from '@/providers/AuthProvider';
import { useUpdateProfile } from '@/hooks/useSettings';
import { ApiError, errorMessage } from '@/lib/api';
import { emailSchema, usernameSchema } from '@/lib/validation';

const localSchema = z.object({ username: usernameSchema, email: z.union([emailSchema, z.literal('')]) });
// Externe Konten (LDAP/AD): Benutzername wird nicht geändert und daher nicht geprüft
const externalSchema = z.object({ username: z.string(), email: z.union([emailSchema, z.literal('')]) });
type Values = z.infer<typeof localSchema>;

const SOURCE = { local: 'Lokales Konto', ldap: 'LDAP', ad: 'Active Directory' } as const;

export function ProfileTab() {
  const { user } = useAuth();
  const mut = useUpdateProfile();
  const external = user?.authSource !== 'local';
  const { register, handleSubmit, reset, formState: { errors, isDirty } } = useForm<Values>({
    resolver: zodResolver(external ? externalSchema : localSchema),
    values: { username: user?.username ?? '', email: user?.email ?? '' },
  });

  if (!user) return null;

  const onSubmit = (v: Values) => {
    const body: { username?: string; email?: string } = {};
    if (!external && v.username !== user.username) body.username = v.username;
    if (v.email !== user.email) body.email = v.email;
    if (!Object.keys(body).length) return;
    mut.mutate(body, {
      onSuccess: ({ user: u }) => {
        toast.success('Profil gespeichert');
        reset({ username: u.username, email: u.email });
      },
      onError: (e) => toast.error('Profil konnte nicht gespeichert werden', { description: errorMessage(e) }),
    });
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="max-w-2xl">
      <Card>
        <CardHeader
          title="Profil"
          description="Benutzername und E-Mail-Adresse Ihres Kontos."
          actions={<Badge variant={user.role === 'admin' ? 'accent' : 'neutral'}>{ROLE_LABELS[user.role]} · {SOURCE[user.authSource]}</Badge>}
        />
        <CardContent className="space-y-4">
          {external && (
            <Alert variant="info">
              Ihr Konto wird über {SOURCE[user.authSource]} verwaltet. Der Benutzername kann hier nicht geändert werden;
              die E-Mail-Adresse wird nur lokal gespeichert.
            </Alert>
          )}
          <Field label="Benutzername" htmlFor="p-username" error={errors.username?.message}>
            <Input id="p-username" autoComplete="username" disabled={external} aria-invalid={!!errors.username} {...register('username')} />
          </Field>
          <Field label="E-Mail" htmlFor="p-email" error={errors.email?.message}>
            <Input id="p-email" type="email" autoComplete="email" aria-invalid={!!errors.email} {...register('email')} />
          </Field>
          {mut.error instanceof ApiError && mut.error.detailMessages.length > 0 && (
            <Alert variant="danger" title={mut.error.message}>
              <ul className="list-disc pl-4">{mut.error.detailMessages.map((m) => <li key={m}>{m}</li>)}</ul>
            </Alert>
          )}
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={mut.isPending} disabled={!isDirty}>Speichern</Button>
        </CardFooter>
      </Card>
    </form>
  );
}
