import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import {
  TEMA_STORAGE_KEY,
  aplicarTema,
  temaAtual,
  temaDoSistema,
  type Tema,
} from '../lib/tema';

/** Botão único de alternar entre modo claro e modo escuro.
 *
 * Usado no topo de todas as páginas (Central, Login, Motorista,
 * CadastroMotorista e Acompanhar). A preferência é salva em localStorage
 * e, sem preferência salva, acompanha o tema do sistema.
 */
export default function ThemeToggle() {
  const [tema, setTema] = useState<Tema>(() => temaAtual());

  // Mantém o botão sincronizado se outra aba/janela mudar o tema, e
  // acompanha o tema do sistema enquanto não houver preferência salva.
  useEffect(() => {
    const aoMudarStorage = (e: StorageEvent) => {
      if (e.key === TEMA_STORAGE_KEY) setTema(temaAtual());
    };
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const aoMudarSistema = () => {
      try {
        if (window.localStorage.getItem(TEMA_STORAGE_KEY) == null) {
          const proximo = temaDoSistema();
          aplicarTema(proximo);
          setTema(proximo);
        }
      } catch {
        // Sem localStorage, ignora a mudança do sistema.
      }
    };
    window.addEventListener('storage', aoMudarStorage);
    media.addEventListener('change', aoMudarSistema);
    return () => {
      window.removeEventListener('storage', aoMudarStorage);
      media.removeEventListener('change', aoMudarSistema);
    };
  }, []);

  function alternar() {
    const proximo: Tema = tema === 'escuro' ? 'claro' : 'escuro';
    aplicarTema(proximo);
    setTema(proximo);
  }

  const escuro = tema === 'escuro';

  return (
    <button
      type="button"
      onClick={alternar}
      aria-label={escuro ? 'Mudar para o modo claro' : 'Mudar para o modo escuro'}
      title={escuro ? 'Mudar para o modo claro' : 'Mudar para o modo escuro'}
      className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-input bg-card/80 text-foreground shadow-sm transition hover:border-teal-400 hover:bg-accent"
    >
      {escuro ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}
