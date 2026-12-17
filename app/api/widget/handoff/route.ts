import { createHandoffHandler } from '@/lib/handoff';
import { widgetOptions } from '@/lib/widgetHttp';

export const dynamic = 'force-dynamic';
export const POST = createHandoffHandler();
export const OPTIONS = widgetOptions;
