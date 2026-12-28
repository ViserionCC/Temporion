import { createFileRoute } from '@tanstack/react-router';
import { PublicOnly } from '@/components/guards';

export const Route = createFileRoute('/_public')({ component: () => <PublicOnly /> });
