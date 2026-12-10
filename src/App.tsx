import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';

const Central = lazy(() => import('./pages/Central'));
const Motorista = lazy(() => import('./pages/Motorista'));
const Acompanhar = lazy(() => import('./pages/Acompanhar'));
const CadastroMotorista = lazy(() => import('./pages/CadastroMotorista'));
const Login = lazy(() => import('./pages/Login'));

export default function App() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
          Carregando Sennx Mobilidade…
        </div>
      }
    >
      <Routes>
        <Route path="/" element={<Central />} />
        <Route path="/login" element={<Login />} />
        <Route path="/motorista" element={<Motorista />} />
        <Route path="/acompanhar" element={<Acompanhar />} />
        <Route path="/motorista/cadastro" element={<CadastroMotorista />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
