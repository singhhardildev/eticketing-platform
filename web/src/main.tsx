import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { ApiError } from '@/api/client';
import { AdminLayout } from '@/components/AdminLayout';
import { CustomerLayout } from '@/components/CustomerLayout';
import { RouteError } from '@/components/RouteError';
import { Spinner } from '@/components/ui';
import { AdminLogin } from '@/pages/admin/AdminLogin';
import { BuyPage } from '@/pages/BuyPage';
import { CheckoutPage } from '@/pages/CheckoutPage';
import { NotFound } from '@/pages/NotFound';
import { SuccessPage } from '@/pages/SuccessPage';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Do not retry client errors (4xx); retry network and server errors twice.
      retry: (count, error) =>
        !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      refetchOnWindowFocus: false,
      // Requests have their own 15s timeout; never park a query because the browser guesses it is offline.
      networkMode: 'always',
    },
    mutations: { networkMode: 'always' },
  },
});

const router = createBrowserRouter([
  {
    element: <CustomerLayout />,
    errorElement: <RouteError />,
    children: [
      { path: '/', element: <BuyPage /> },
      { path: '/checkout/:orderId', element: <CheckoutPage /> },
      { path: '/orders/:orderId', element: <SuccessPage /> },
      { path: '*', element: <NotFound /> },
    ],
  },
  { path: '/admin/login', element: <AdminLogin />, errorElement: <RouteError /> },
  {
    path: '/admin',
    element: <AdminLayout />,
    errorElement: <RouteError />,
    // Shown while a backoffice page's code loads on a direct visit.
    hydrateFallbackElement: (
      <div className="paper paper-center">
        <Spinner label="Loading the backoffice" />
      </div>
    ),
    children: [
      // Backoffice pages load on demand; customers never download them.
      {
        index: true,
        lazy: async () => ({ Component: (await import('@/pages/admin/TransactionsPage')).TransactionsPage }),
      },
      {
        path: 'ledger',
        lazy: async () => ({ Component: (await import('@/pages/admin/LedgerPage')).LedgerPage }),
      },
      {
        path: 'orders',
        lazy: async () => ({ Component: (await import('@/pages/admin/OrdersPage')).OrdersPage }),
      },
      {
        path: 'stock',
        lazy: async () => ({ Component: (await import('@/pages/admin/StockPage')).StockPage }),
      },
      {
        path: 'deliveries',
        lazy: async () => ({ Component: (await import('@/pages/admin/DeliveriesPage')).DeliveriesPage }),
      },
    ],
  },
]);

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
}
