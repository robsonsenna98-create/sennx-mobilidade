import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, CarTaxiFront, Loader2, Lock, LogIn, Mail } from 'lucide-react';
import { supabase } from '../integrations/supabase/client';
import ThemeToggle from '../components/ThemeToggle';

function traduzErroLogin(mensagem: string): string {
  if (mensagem.includes('Invalid login credentials')) {
    return 'E-mail ou senha incorretos. Confira e tente novamente.';
  }
  if (mensagem.includes('Email not confirmed')) {
    return 'E-mail ainda não confirmado. Confirme o e-mail antes de entrar.';
  }
  if (mensagem.includes('Too many requests')) {
    return 'Muitas tentativas. Aguarde alguns minutos e tente novamente.';
  }
  return mensagem || 'Não foi possível entrar. Tente novamente.';
}

// Link de recuperação de senha chega com type=recovery no hash; o Supabase
// cria a sessão a partir dele, então mostramos "definir nova senha" em vez
// de entrar direto na Central.
const HASH_INICIAL = typeof window !== 'undefined' ? window.location.hash : '';
const VEIO_DE_RECUPERACAO = HASH_INICIAL.includes('type=recovery');

export default function Login() {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [checandoSessao, setChecandoSessao] = useState(!VEIO_DE_RECUPERACAO);
  const [recuperandoSenha, setRecuperandoSenha] = useState(VEIO_DE_RECUPERACAO);
  const [novaSenha, setNovaSenha] = useState('');
  const [confirmacao, setConfirmacao] = useState('');

  // Se já estiver logado, vai direto para a Central.
  useEffect(() => {
    if (VEIO_DE_RECUPERACAO) return;
    let ativo = true;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!ativo) return;
        if (data.session) {
          navigate('/', { replace: true });
        } else {
          setChecandoSessao(false);
        }
      })
      .catch(() => {
        if (ativo) setChecandoSessao(false);
      });
    return () => {
      ativo = false;
    };
  }, [navigate]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErro(null);
    if (!email.trim() || !password) {
      setErro('Informe o e-mail e a senha.');
      return;
    }
    setCarregando(true);
    let error: { message: string } | null = null;
    try {
      ({ error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      }));
    } catch {
      error = { message: 'Falha de conexão. Verifique a internet e tente novamente.' };
    }
    setCarregando(false);
    if (error) {
      setErro(traduzErroLogin(error.message));
      return;
    }
    navigate('/', { replace: true });
  }

  async function esqueciSenha() {
    const alvo = email.trim().toLowerCase();
    if (!alvo) {
      setErro('Digite o seu e-mail acima e clique em "Esqueci minha senha".');
      return;
    }
    setCarregando(true); setErro(null); setAviso(null);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(alvo, {
        redirectTo: `${window.location.origin}/login`,
      });
      if (error) setErro(traduzErroLogin(error.message));
      else setAviso('Se este e-mail tiver conta, enviamos um link para definir uma nova senha. Confira a caixa de entrada (e o spam).');
    } catch {
      setErro('Falha de conexão ao enviar o link. Tente novamente.');
    } finally { setCarregando(false); }
  }

  async function salvarNovaSenha(e: React.FormEvent) {
    e.preventDefault();
    if (novaSenha.length < 8) { setErro('A nova senha precisa de pelo menos 8 caracteres.'); return; }
    if (novaSenha !== confirmacao) { setErro('As senhas não conferem.'); return; }
    setCarregando(true); setErro(null);
    const { error } = await supabase.auth.updateUser({ password: novaSenha });
    setCarregando(false);
    if (error) { setErro(traduzErroLogin(error.message)); return; }
    setRecuperandoSenha(false);
    navigate('/', { replace: true });
  }

  if (checandoSessao) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center p-4">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md animate-[fadeUp_.5s_ease_both]">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-[4.5rem] w-[4.5rem] items-center justify-center rounded-[1.4rem] bg-gradient-to-br from-teal-500 to-sky-600 text-white shadow-xl shadow-teal-600/35">
            <CarTaxiFront className="h-9 w-9" />
          </div>
          <h1 className="bg-gradient-to-r from-teal-700 to-sky-700 bg-clip-text text-3xl font-extrabold tracking-tight text-transparent dark:from-teal-300 dark:to-sky-300">Sennx Mobilidade</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Central de corridas — Marataízes/ES
          </p>
        </div>

        <div className="rounded-[2rem] border border-border/70 bg-card/90 p-6 shadow-[0_25px_60px_-20px_rgba(13,148,136,0.45)] backdrop-blur sm:p-8">
          <h2 className="text-lg font-semibold">{recuperandoSenha ? 'Definir nova senha' : 'Entrar na Central'}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {recuperandoSenha
              ? 'Você chegou pelo link de recuperação. Defina a nova senha da sua conta Sennx.'
              : 'Use o e-mail e a senha da sua conta Sennx.'}
          </p>

          {recuperandoSenha ? (
          <form onSubmit={salvarNovaSenha} className="mt-6 space-y-4">
            <div className="space-y-2">
              <label htmlFor="nova-senha" className="text-sm font-medium">Nova senha</label>
              <input id="nova-senha" type="password" autoComplete="new-password" placeholder="••••••••"
                value={novaSenha} onChange={(e) => setNovaSenha(e.target.value)}
                className="w-full rounded-xl border border-input bg-background/80 px-3 py-3 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20" />
            </div>
            <div className="space-y-2">
              <label htmlFor="confirmar-senha" className="text-sm font-medium">Confirmar nova senha</label>
              <input id="confirmar-senha" type="password" autoComplete="new-password" placeholder="••••••••"
                value={confirmacao} onChange={(e) => setConfirmacao(e.target.value)}
                className="w-full rounded-xl border border-input bg-background/80 px-3 py-3 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20" />
            </div>
            {erro && (
              <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{erro}</span>
              </div>
            )}
            <button type="submit" disabled={carregando}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-teal-600/30 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60">
              {carregando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
              {carregando ? 'Salvando…' : 'Salvar nova senha e entrar'}
            </button>
          </form>
          ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div className="space-y-2">
              <label htmlFor="email" className="text-sm font-medium">
                E-mail
              </label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  placeholder="seu@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-xl border border-input bg-background/80 py-3 pl-10 pr-3 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="password" className="text-sm font-medium">
                Senha
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-xl border border-input bg-background/80 py-3 pl-10 pr-3 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                />
              </div>
            </div>

            {erro && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{erro}</span>
              </div>
            )}
            {!erro && HASH_INICIAL.includes('error') && (
              <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>O link usado expirou ou já foi utilizado. Peça um novo em "Esqueci minha senha".</span>
              </div>
            )}
            {aviso && (
              <div className="rounded-md border border-teal-600/30 bg-teal-600/10 px-3 py-2 text-sm text-teal-800 dark:text-teal-200">
                {aviso}
              </div>
            )}

            <button
              type="submit"
              disabled={carregando}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-teal-600/30 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
            >
              {carregando ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <LogIn className="h-4 w-4" />
              )}
              {carregando ? 'Entrando…' : 'Entrar'}
            </button>
            <button type="button" onClick={() => void esqueciSenha()} disabled={carregando}
              className="w-full py-1 text-sm font-medium text-teal-700 hover:underline disabled:opacity-60 dark:text-teal-300">
              Esqueci minha senha
            </button>
          </form>
          )}

          <div className="mt-6 border-t border-border pt-4 text-center text-sm text-muted-foreground">
            Sou motorista?{' '}
            <Link
              to="/motorista/cadastro"
              className="font-medium text-primary hover:underline"
            >
              Faça seu cadastro
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
