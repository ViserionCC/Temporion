import { createFileRoute } from '@tanstack/react-router';
import MonthPage from '@/pages/MonthPage';

export const Route = createFileRoute('/_app/monat')({ component: MonthPage });
