import { z } from 'zod';

// zod prüft sonst per `new Function`, ob es Code erzeugen darf. Die CSP verbietet das (gewollt), Firefox meldet
// dafür bei jedem Laden einen Fehler in der Konsole. Muss vor dem ersten z.object() laufen.
z.config({ jitless: true });

export { z };
