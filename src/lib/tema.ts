/** Tema claro/escuro do app (Sennx Mobilidade).
 *
 * A preferência fica salva em localStorage; sem preferência salva, respeita
 * o tema do sistema/aparelho (prefers-color-scheme). O tema é aplicado com
 * a classe `dark` no <html> (Tailwind darkMode: 'class').
 */

export type Tema = 'claro' | 'escuro';

/** Chave da preferência salva em localStorage. */
export const TEMA_STORAGE_KEY = 'sennx-mobilidade-tema';

/** Tema do sistema/aparelho neste momento. */
export function temaDoSistema(): Tema {
  if (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  ) {
    return 'escuro';
  }
  return 'claro';
}

/** Tema inicial: preferência salva, ou o tema do sistema na primeira visita. */
export function temaInicial(): Tema {
  try {
    const salvo = window.localStorage.getItem(TEMA_STORAGE_KEY);
    if (salvo === 'claro' || salvo === 'escuro') return salvo;
  } catch {
    // localStorage indisponível (ex.: modo privado restrito): usa o sistema.
  }
  return temaDoSistema();
}

/** Aplica o tema no <html> e salva a preferência. */
export function aplicarTema(tema: Tema): void {
  document.documentElement.classList.toggle('dark', tema === 'escuro');
  try {
    window.localStorage.setItem(TEMA_STORAGE_KEY, tema);
  } catch {
    // Sem localStorage, o tema vale só para esta sessão.
  }
}

/** Tema atualmente aplicado no <html>. */
export function temaAtual(): Tema {
  return document.documentElement.classList.contains('dark')
    ? 'escuro'
    : 'claro';
}
