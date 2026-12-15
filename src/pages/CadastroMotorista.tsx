import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  CarTaxiFront,
  CheckCircle2,
  Loader2,
  Send,
  UserPlus,
} from 'lucide-react';
import { supabase } from '../integrations/supabase/client';
import ThemeToggle from '../components/ThemeToggle';

interface FormMotorista {
  nome: string;
  telefone: string;
  cpf: string;
  cnh: string;
  carroModelo: string;
  carroCor: string;
  carroPlaca: string;
  carroAno: string;
  pixChave: string;
  bairroBase: string;
}

const INICIAL: FormMotorista = {
  nome: '',
  telefone: '',
  cpf: '',
  cnh: '',
  carroModelo: '',
  carroCor: '',
  carroPlaca: '',
  carroAno: '',
  pixChave: '',
  bairroBase: '',
};

export default function CadastroMotorista() {
  const [form, setForm] = useState<FormMotorista>(INICIAL);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [enviado, setEnviado] = useState(false);

  function set(campo: keyof FormMotorista, valor: string) {
    setForm((f) => ({ ...f, [campo]: valor }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErro(null);

    const obrigatorios: [keyof FormMotorista, string][] = [
      ['nome', 'Nome completo'],
      ['telefone', 'Telefone / WhatsApp'],
      ['carroModelo', 'Modelo do carro'],
      ['carroPlaca', 'Placa do carro'],
      ['bairroBase', 'Bairro base'],
    ];
    const faltando = obrigatorios.filter(([campo]) => !form[campo].trim());
    if (faltando.length > 0) {
      setErro(`Preencha os campos obrigatórios: ${faltando.map(([, r]) => r).join(', ')}.`);
      return;
    }

    const ano = form.carroAno.trim() ? Number(form.carroAno.trim()) : null;
    if (form.carroAno.trim() && (Number.isNaN(ano) || (ano as number) < 1900 || (ano as number) > 2100)) {
      setErro('Informe um ano válido para o carro.');
      return;
    }

    const digitos = form.telefone.replace(/\D/g, '');
    const telefone = digitos.startsWith('55') && digitos.length > 11 ? digitos : `55${digitos}`;
    if (telefone.length < 12 || telefone.length > 13) {
      setErro('Informe um telefone/WhatsApp válido com DDD, ex.: (28) 99999-9999.');
      return;
    }
    setEnviando(true);
    const { error } = await supabase.from('mob_motoristas').insert({
      nome: form.nome.trim(),
      telefone,
      cpf: form.cpf.trim() || null,
      cnh: form.cnh.trim() || null,
      carro_modelo: form.carroModelo.trim(),
      carro_cor: form.carroCor.trim() || null,
      carro_placa: form.carroPlaca.trim().toUpperCase(),
      carro_ano: ano,
      pix_chave: form.pixChave.trim() || null,
      bairro_base: form.bairroBase.trim(),
      status: 'pendente',
      online: false,
    });
    setEnviando(false);

    if (error) {
      if (error.code === '23505') {
        setErro('Este telefone já está cadastrado. Se já enviou o cadastro, aguarde a aprovação da central.');
      } else {
        setErro(`Não foi possível enviar o cadastro: ${error.message}`);
      }
      return;
    }
    setEnviado(true);
  }

  if (enviado) {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-background p-4">
        <div className="absolute right-4 top-4">
          <ThemeToggle />
        </div>
        <div className="w-full max-w-md rounded-2xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/70 p-8 text-center">
          <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600 dark:text-emerald-400" />
          <h1 className="mt-4 text-xl font-bold text-emerald-900 dark:text-emerald-100">Cadastro enviado!</h1>
          <p className="mt-2 text-sm text-emerald-800 dark:text-emerald-200">
            Cadastro enviado, aguardando aprovação da central. Assim que for aprovado, você
            começará a receber ofertas de corrida no WhatsApp.
          </p>
          <Link
            to="/login"
            className="mt-6 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Voltar para a Central
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-background p-4">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-lg">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-[1.3rem] bg-gradient-to-br from-teal-500 to-sky-600 text-white shadow-xl shadow-teal-600/35">
            <CarTaxiFront className="h-8 w-8" />
          </div>
          <h1 className="text-xl font-bold">Sennx Mobilidade</h1>
          <p className="text-sm text-muted-foreground">
            Cadastro de motorista — Marataízes/ES
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-[2rem] border border-border/70 bg-card/90 p-6 shadow-[0_25px_60px_-20px_rgba(13,148,136,0.45)] backdrop-blur sm:p-8"
        >
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <UserPlus className="h-5 w-5 text-primary" />
            Quero dirigir
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Preencha os dados abaixo. A central vai analisar e aprovar seu cadastro.
          </p>

          <div className="mt-6 space-y-4">
            <label className="block text-sm font-medium">
              Nome completo *
              <input
                type="text"
                required
                placeholder="Seu nome completo"
                value={form.nome}
                onChange={(e) => set('nome', e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
              />
            </label>

            <label className="block text-sm font-medium">
              Telefone / WhatsApp *
              <input
                type="tel"
                required
                placeholder="(28) 99999-9999"
                value={form.telefone}
                onChange={(e) => set('telefone', e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
              />
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium">
                CPF
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="000.000.000-00"
                  value={form.cpf}
                  onChange={(e) => set('cpf', e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                />
              </label>
              <label className="block text-sm font-medium">
                CNH
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="Número da CNH"
                  value={form.cnh}
                  onChange={(e) => set('cnh', e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                />
              </label>
            </div>

            <label className="block text-sm font-medium">
              Carro — modelo *
              <input
                type="text"
                required
                placeholder="Ex.: Onix, HB20, Gol"
                value={form.carroModelo}
                onChange={(e) => set('carroModelo', e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
              />
            </label>

            <div className="grid gap-4 sm:grid-cols-3">
              <label className="block text-sm font-medium">
                Cor
                <input
                  type="text"
                  placeholder="Ex.: Branco"
                  value={form.carroCor}
                  onChange={(e) => set('carroCor', e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                />
              </label>
              <label className="block text-sm font-medium">
                Placa *
                <input
                  type="text"
                  required
                  placeholder="ABC1D23"
                  value={form.carroPlaca}
                  onChange={(e) => set('carroPlaca', e.target.value.toUpperCase())}
                  className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm uppercase outline-none focus:ring-2 focus:ring-ring"
                />
              </label>
              <label className="block text-sm font-medium">
                Ano
                <input
                  type="number"
                  inputMode="numeric"
                  min="1900"
                  max="2100"
                  placeholder="2020"
                  value={form.carroAno}
                  onChange={(e) => set('carroAno', e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
                />
              </label>
            </div>

            <label className="block text-sm font-medium">
              Chave Pix (para receber os pagamentos)
              <input
                type="text"
                placeholder="CPF, e-mail, telefone ou chave aleatória"
                value={form.pixChave}
                onChange={(e) => set('pixChave', e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
              />
            </label>

            <label className="block text-sm font-medium">
              Bairro base *
              <input
                type="text"
                required
                placeholder="Ex.: Centro"
                value={form.bairroBase}
                onChange={(e) => set('bairroBase', e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-input bg-background/80 px-3.5 py-2.5 text-sm shadow-inner outline-none transition focus:border-teal-500 focus:ring-4 focus:ring-teal-500/20"
              />
            </label>
          </div>

          {erro && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{erro}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={enviando}
            className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-teal-600 to-sky-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-teal-600/30 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
          >
            {enviando ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            {enviando ? 'Enviando…' : 'Enviar cadastro'}
          </button>

          <p className="mt-4 text-center text-xs text-muted-foreground">
            * Campos obrigatórios. Já tem conta na central?{' '}
            <Link to="/login" className="font-medium text-primary hover:underline">
              Entrar
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
