import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, useIsRestoring } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { persistOptions, persistLastKnownValues, markRestoredQueriesStale } from "@/lib/queryPersistence";
import { BrowserRouter, Routes, Route, useNavigate, useLocation } from "react-router-dom";
import { AuthProvider } from "@/contexts/AuthContext";
import { ProfileDataProvider } from "@/contexts/ProfileDataContext";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { NotificationProvider } from "@/contexts/NotificationContext";
import { NotificationPreferencesProvider } from "@/contexts/NotificationPreferencesContext";
import { setNotificationNavigate } from "@/utils/notifications/generator";
import { preloadWhenIdle } from "@/utils/preloadWhenIdle";
import { useEffect, Suspense, lazy } from "react";
import { App as CapacitorApp } from '@capacitor/app';
import * as Sentry from "@sentry/react";
import { useIOSOptimizations } from "@/hooks/useIOSOptimizations";
import { useStatusBar } from "@/hooks/useStatusBar";
import ScrollToTop from "./components/ScrollToTop";
import BottomNav from "./components/BottomNav";
import Navigation from "./components/Navigation";
import Footer from "./components/Footer";
import { AnimatedRoutes } from "./components/AnimatedRoutes";
import { OfflineBanner } from "./components/OfflineBanner";
import { SplashScreen } from "./components/SplashScreen";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { GlobalNotifications } from "./components/GlobalNotifications";
import { GlobalAddPlantDialog } from "./components/GlobalAddPlantDialog";

type PageImport = () => Promise<{ default: React.ComponentType<unknown> }>;

// Every lazy page's import, so they can be preloaded in the background after startup
const pageImports: PageImport[] = [];

// Retry dynamic imports once on failure (handles stale chunks after deploys)
function lazyWithRetry(importFn: PageImport) {
  pageImports.push(importFn);
  return lazy(() =>
    importFn().catch(() => {
      const hasReloaded = sessionStorage.getItem('chunk-reload');
      if (!hasReloaded) {
        sessionStorage.setItem('chunk-reload', '1');
        window.location.reload();
        return new Promise(() => {}); // never resolves — page is reloading
      }
      sessionStorage.removeItem('chunk-reload');
      return importFn(); // rethrow on second failure
    })
  );
}

// Lazy load pages for better performance
const Index = lazyWithRetry(() => import("./pages/Index"));
const Auth = lazyWithRetry(() => import("./pages/Auth"));
const Onboarding = lazyWithRetry(() => import("./pages/Onboarding"));
const ForgotPassword = lazyWithRetry(() => import("./pages/ForgotPassword"));
const ResetPassword = lazyWithRetry(() => import("./pages/ResetPassword"));
const PlantCatalogPage = lazyWithRetry(() => import("./pages/PlantCatalog"));
const PlantDetails = lazyWithRetry(() => import("./pages/PlantDetails"));
const MyPlants = lazyWithRetry(() => import("./pages/MyPlants"));
const MyPlantDetails = lazyWithRetry(() => import("./pages/MyPlantDetails"));
const Households = lazyWithRetry(() => import("./pages/Households"));
const HouseholdManagement = lazyWithRetry(() => import("./pages/HouseholdManagement"));
const Profile = lazyWithRetry(() => import("./pages/Profile"));
const Settings = lazyWithRetry(() => import("./pages/Settings"));
const About = lazyWithRetry(() => import("./pages/About"));
const Analytics = lazyWithRetry(() => import("./pages/Analytics"));
const PrivacyPolicy = lazyWithRetry(() => import("./pages/PrivacyPolicy"));
const TermsOfService = lazyWithRetry(() => import("./pages/TermsOfService"));
const Discover = lazyWithRetry(() => import("./pages/Discover"));
const ArticlesGrid = lazyWithRetry(() => import("./pages/ArticlesGrid"));
const MyArticles = lazyWithRetry(() => import("./pages/MyArticles"));
const NotFound = lazyWithRetry(() => import("./pages/NotFound"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000, // 30s — reuse cached data across navigations
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

persistLastKnownValues(queryClient);

// Download every page's code once the app is idle, so the first visit to a page
// doesn't have to wait on the network (most noticeable right after a cache clear)
const usePreloadPages = () => {
  useEffect(() => preloadWhenIdle(pageImports), []);
};

// Inner component to access useNavigate
const AppRoutes = () => {
  const navigate = useNavigate();

  usePreloadPages();

  // Enable iOS-specific optimizations (swipe-to-go-back, haptics)
  useIOSOptimizations();

  // Manage iOS status bar theming
  useStatusBar();

  // Set up navigation for notification actions
  useEffect(() => {
    setNotificationNavigate(navigate);
  }, [navigate]);

  // Handle Hardware Back Button (Android)
  useEffect(() => {
    CapacitorApp.addListener('backButton', ({ canGoBack }) => {
      if (canGoBack) {
        navigate(-1);
      } else {
        CapacitorApp.exitApp();
      }
    });

    return () => {
      CapacitorApp.removeAllListeners();
    };
  }, [navigate]);

  const location = useLocation();
  // Onboarding is a full-screen flow without the navigation or footer
  const showSiteChrome = location.pathname !== "/onboarding";

  return (
    <>
      <SplashScreen />
      <ScrollToTop />
      <OfflineBanner />
      <GlobalNotifications />
      {showSiteChrome && <BottomNav />}
      <GlobalAddPlantDialog />
      {/* Navigation and Footer are mounted once, outside the animated/suspended region, so they stay put across navigations */}
      {showSiteChrome && <Navigation />}
      {/* Leave room for the sidebar: an icon rail at lg, the full sidebar at xl */}
      {/* Full-height column so the footer stays at the bottom on short pages */}
      <div className={showSiteChrome ? "lg:pl-[92px] xl:pl-[248px] min-h-dvh flex flex-col" : undefined}>
      <div className="flex-1">
      <Suspense fallback={<div className="min-h-dvh bg-background" />}>
        <AnimatedRoutes>
          <Routes location={location}>
            <Route path="/" element={<Index />} />
            <Route path="/auth" element={<Auth />} />
            <Route path="/onboarding" element={<Onboarding />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/plant-catalog" element={<PlantCatalogPage />} />
            <Route
              path="/plant-details/:plantName"
              element={<PlantDetails />}
            />
            <Route path="/my-plants" element={<ProtectedRoute><MyPlants /></ProtectedRoute>} />
            <Route
              path="/my-plants/:plantId"
              element={<ProtectedRoute><MyPlantDetails /></ProtectedRoute>}
            />
            <Route path="/households" element={<ProtectedRoute><Households /></ProtectedRoute>} />
            <Route
              path="/households/:id"
              element={<ProtectedRoute><HouseholdManagement /></ProtectedRoute>}
            />
            <Route path="/profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />
            <Route path="/settings" element={<ProtectedRoute><Settings /></ProtectedRoute>} />
            <Route path="/analytics" element={<ProtectedRoute><Analytics /></ProtectedRoute>} />
            <Route path="/discover" element={<Discover />} />
            <Route path="/discover/articles" element={<ArticlesGrid />} />
            <Route path="/my-articles" element={<ProtectedRoute><MyArticles /></ProtectedRoute>} />
            <Route path="/about" element={<About />} />
            <Route path="/privacy-policy" element={<PrivacyPolicy />} />
            <Route path="/terms-of-service" element={<TermsOfService />} />
            {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </AnimatedRoutes>
      </Suspense>
      </div>
      {showSiteChrome && <Footer />}
      </div>
    </>
  );
};

/**
 * Holds the first render until the saved snapshot is in the cache. That takes a few milliseconds
 * (it's in localStorage), and rendering earlier would draw every page empty and then full.
 */
const AfterRestore = ({ children }: { children: React.ReactNode }) =>
  useIsRestoring() ? null : <>{children}</>;

/**
 * Combines all app-level context providers in a single component
 * Reduces nesting complexity and improves readability.
 * The query provider restores the plant lists saved last session, so the dashboard
 * can render before the network answers.
 */
const AppProviders: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <PersistQueryClientProvider
    client={queryClient}
    persistOptions={persistOptions}
    onSuccess={() => markRestoredQueriesStale(queryClient)}
  >
    <AfterRestore>
    <ThemeProvider defaultTheme="system" storageKey="sprouthub-ui-theme">
      <TooltipProvider>
        <Toaster />
        {/* v7_startTransition: keep the current page on screen while the next page's code loads,
            instead of blanking to the Suspense fallback */}
        <BrowserRouter future={{ v7_startTransition: true }}>
          <AuthProvider>
            <ProfileDataProvider>
              <NotificationPreferencesProvider>
                <NotificationProvider>
                  {children}
                </NotificationProvider>
              </NotificationPreferencesProvider>
            </ProfileDataProvider>
          </AuthProvider>
        </BrowserRouter>
      </TooltipProvider>
    </ThemeProvider>
    </AfterRestore>
  </PersistQueryClientProvider>
);

const App = () => (
  <Sentry.ErrorBoundary
    fallback={({ error, resetError }) => (
      <div className="min-h-dvh bg-background flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-card rounded-lg shadow-lg p-6 space-y-4">
          <h1 className="text-2xl font-bold text-destructive">
            Oops! Something went wrong
          </h1>
          <p className="text-muted-foreground">
            We're sorry, but something unexpected happened. The error has been
            reported and we'll look into it.
          </p>
          {import.meta.env.DEV && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                Error details (dev only)
              </summary>
              <pre className="mt-2 p-2 bg-muted rounded text-xs overflow-auto">
                {error instanceof Error ? error.message : 'An unknown error occurred'}
              </pre>
            </details>
          )}
          <button
            onClick={() => {
              resetError();
              window.location.href = "/";
            }}
            className="w-full bg-primary text-primary-foreground hover:bg-primary/90 py-2 px-4 rounded-lg font-medium transition-colors"
          >
            Return to Home
          </button>
        </div>
      </div>
    )}
    showDialog={false}
  >
    <AppProviders>
      <AppRoutes />
    </AppProviders>
  </Sentry.ErrorBoundary>
);

export default App;
