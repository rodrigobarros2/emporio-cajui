import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md pt-20 text-center">
      <h1 className="text-4xl font-extrabold">Página não encontrada</h1>
      <p className="mt-2 text-sombra">O endereço pode ter sido digitado errado ou a página saiu do ar.</p>
      <Link to="/" className="btn btn-primario mt-6">
        Ir para a loja
      </Link>
    </div>
  );
}
