import OpenOfferReply from './pages/OpenOfferReply.jsx';
import React from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';

import Layout from './components/Layout.jsx';
import { LanguageProvider } from './utils/i18n.jsx';
import MandantGuard from './components/MandantGuard.jsx';
import CustomerGuard from './components/CustomerGuard.jsx';
import { FeatureGuard, FeatureProvider } from './components/FeatureAccess.jsx';

import Start from './pages/Start.jsx';

import CustomersList from './pages/CustomersList.jsx';
import CustomerCreate from './pages/CustomerCreate.jsx';
import CustomerDetail from './pages/CustomerDetail.jsx';
import EmployeeDetail from './pages/EmployeeDetail.jsx';

import ProductsList from './pages/ProductsList.jsx';
import VlList from './pages/VlList.jsx';
import IntercompanyPilot from './pages/IntercompanyPilot.jsx';
import Timeline from './pages/Timeline.jsx';
import Settings from './pages/Settings.jsx';
import ProductDetail from './pages/ProductDetail.jsx';
import ProductWpzDetail from './pages/ProductWpzDetail.jsx';
import OrderCart from './pages/OrderCart.jsx';
import PurchaseCart from './pages/PurchaseCart.jsx';
import OptionOrderPurchase from './pages/OptionOrderPurchase.jsx';
import { OfferOrderStart, OfferOrderPurchase } from './pages/OfferOrderPurchase.jsx';

import OrdersList from './pages/OrdersList.jsx';
import OrderDetail from './pages/OrderDetail.jsx';
import OrderCreate from './pages/OrderCreate.jsx';
import TempOrdersList from './pages/TempOrdersList.jsx';
import TempOrderDetail from './pages/TempOrderDetail.jsx';
import TempOrderForm from './pages/TempOrderForm.jsx';
import TempOffersList from './pages/TempOffersList.jsx';
import TempOfferEditor from './pages/TempOfferEditor.jsx';
import TempOfferDetail from './pages/TempOfferDetail.jsx';
import TempPurchaseOrdersList from './pages/TempPurchaseOrdersList.jsx';
import TempPurchaseOrderDetail from './pages/TempPurchaseOrderDetail.jsx';
import TempPurchaseOrderForm from './pages/TempPurchaseOrderForm.jsx';
import OptionsList from './pages/OptionsList.jsx';
import OptionDetail from './pages/OptionDetail.jsx';
import ForecastList from './pages/ForecastList.jsx';
import DatabaseUnavailable from './pages/DatabaseUnavailable.jsx';

function LegacyVlRedirect() {
  const { pathname, search, hash, state } = useLocation();
  return <Navigate to={{ pathname: pathname.replace(/^\/vl-new/i, '/vl'), search, hash }} state={state} replace />;
}

function AppRoutes() {
  const location = useLocation();
  const backgroundLocation = location.state?.backgroundLocation || null;

  return (
    <>
      <Routes location={backgroundLocation || location}>
        <Route element={<Layout />}>
          <Route path="/" element={<Start />} />
          <Route path="/offer-replies/:company/:id" element={<OpenOfferReply />} />
          <Route path="/mandants/select" element={<Start selectionMode />} />
          <Route path="/database-unavailable" element={<DatabaseUnavailable />} />

        <Route
          path="/customers"
          element={
            <MandantGuard>
              <CustomersList key="customers" />
            </MandantGuard>
          }
        />
        <Route
          path="/suppliers"
          element={
            <MandantGuard>
              <CustomersList key="suppliers" supplierOnly />
            </MandantGuard>
          }
        />
        <Route
          path="/customers/:customerId/representatives/:shortCode"
          element={
            <MandantGuard>
              <EmployeeDetail />
            </MandantGuard>
          }
        />
        <Route
          path="/employees/:shortCode"
          element={
            <MandantGuard>
              <EmployeeDetail />
            </MandantGuard>
          }
        />
        <Route
          path="/customers/new"
          element={<MandantGuard><CustomerCreate /></MandantGuard>}
        />
        <Route
          path="/customers/:id"
          element={
            <MandantGuard>
              <CustomerDetail />
            </MandantGuard>
          }
        />

        <Route
          path="/products"
          element={
            <MandantGuard>
              <ProductsList />
            </MandantGuard>
          }
        />
        <Route
          path="/vl"
          element={
            <MandantGuard>
              <VlList redesigned />
            </MandantGuard>
          }
        />
        <Route path="/vl/positions/:id" element={<MandantGuard><ProductDetail redesigned /></MandantGuard>} />
        <Route path="/intercompany" element={<MandantGuard><FeatureGuard feature="intercompanyPilot"><IntercompanyPilot /></FeatureGuard></MandantGuard>} />
        <Route path="/vl/reserve" element={<MandantGuard><OrderCreate redesigned /></MandantGuard>} />
        <Route path="/vl-new/*" element={<LegacyVlRedirect />} />
        <Route
          path="/timeline"
          element={
            <MandantGuard>
              <Timeline />
            </MandantGuard>
          }
        />
        <Route
          path="/settings"
          element={
            <MandantGuard>
              <Settings />
            </MandantGuard>
          }
        />
        <Route
          path="/products/:id"
          element={
            <MandantGuard>
              <ProductDetail />
            </MandantGuard>
          }
        />
        <Route
          path="/products/:id/wpz"
          element={
            <MandantGuard>
              <ProductWpzDetail />
            </MandantGuard>
          }
        />
        <Route
          path="/order-cart"
          element={
            <MandantGuard>
              <OrderCart />
            </MandantGuard>
          }
        />
        <Route
          path="/purchase-cart"
          element={
            <MandantGuard>
              <FeatureGuard feature="purchaseOrders"><PurchaseCart /></FeatureGuard>
            </MandantGuard>
          }
        />

        <Route
          path="/orders"
          element={
            <MandantGuard>
              <OrdersList />
            </MandantGuard>
          }
        />
        <Route
          path="/orders/new"
          element={
            <MandantGuard>
              <OrderCreate />
            </MandantGuard>
          }
        />
        <Route
          path="/orders/:id"
          element={
            <MandantGuard>
              <OrderDetail />
            </MandantGuard>
          }
        />

        <Route
          path="/temp-offers"
          element={<MandantGuard><FeatureGuard feature="offers"><TempOffersList /></FeatureGuard></MandantGuard>}
        />
        <Route path="/temp-offers/new" element={<MandantGuard><FeatureGuard feature="offers"><TempOfferEditor /></FeatureGuard></MandantGuard>} />
        <Route path="/temp-offers/:id" element={<MandantGuard><FeatureGuard feature="offers"><TempOfferDetail /></FeatureGuard></MandantGuard>} />
        <Route path="/temp-offers/:id/edit" element={<MandantGuard><FeatureGuard feature="offers"><TempOfferEditor /></FeatureGuard></MandantGuard>} />
        <Route path="/temp-offers/:offerSourceId/order/new" element={<MandantGuard><FeatureGuard feature="offers"><OfferOrderStart /></FeatureGuard></MandantGuard>} />
        <Route path="/temp-offers/:offerSourceId/order-purchase" element={<MandantGuard><FeatureGuard feature="linkedProcurement"><OfferOrderPurchase /></FeatureGuard></MandantGuard>} />
        <Route
          path="/temp-orders"
          element={
            <MandantGuard>
              <TempOrdersList />
            </MandantGuard>
          }
        />
        <Route
          path="/temp-orders/new"
          element={
            <MandantGuard>
              <CustomerGuard>
                <TempOrderForm />
              </CustomerGuard>
            </MandantGuard>
          }
        />
        <Route
          path="/temp-orders/:id"
          element={
            <MandantGuard>
              <TempOrderDetail />
            </MandantGuard>
          }
        />
        <Route
          path="/temp-orders/:id/edit"
          element={
            <MandantGuard>
              <TempOrderForm />
            </MandantGuard>
          }
        />
        <Route
          path="/temp-purchase-orders"
          element={
            <MandantGuard>
              <FeatureGuard feature="purchaseOrders"><TempPurchaseOrdersList /></FeatureGuard>
            </MandantGuard>
          }
        />
        <Route
          path="/temp-purchase-orders/new"
          element={
            <MandantGuard>
              <FeatureGuard feature="purchaseOrders"><PurchaseCart /></FeatureGuard>
            </MandantGuard>
          }
        />
        <Route
          path="/temp-purchase-orders/:id"
          element={
            <MandantGuard>
              <FeatureGuard feature="purchaseOrders"><TempPurchaseOrderDetail /></FeatureGuard>
            </MandantGuard>
          }
        />
        <Route
          path="/temp-purchase-orders/:id/edit"
          element={
            <MandantGuard>
              <FeatureGuard feature="purchaseOrders"><TempPurchaseOrderForm /></FeatureGuard>
            </MandantGuard>
          }
        />
        <Route path="/options" element={<MandantGuard><FeatureGuard feature="options"><OptionsList /></FeatureGuard></MandantGuard>} />
        <Route path="/options/:id" element={<MandantGuard><FeatureGuard feature="options"><OptionDetail /></FeatureGuard></MandantGuard>} />
        <Route path="/options/:id/positions/:positionId" element={<MandantGuard><FeatureGuard feature="options"><OptionDetail /></FeatureGuard></MandantGuard>} />
        <Route path="/options/:id/positions/:positionId/order-purchase" element={<MandantGuard><FeatureGuard feature="linkedProcurement"><OptionOrderPurchase /></FeatureGuard></MandantGuard>} />

        <Route path="/forecast" element={<MandantGuard><FeatureGuard feature="forecast"><ForecastList /></FeatureGuard></MandantGuard>} />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      {backgroundLocation && (
        <Routes>
          <Route
            path="/products/:id"
            element={
              <MandantGuard>
                <ProductDetail modal />
              </MandantGuard>
            }
          />
        </Routes>
      )}
    </>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <FeatureProvider><AppRoutes /></FeatureProvider>
    </LanguageProvider>
  );
}
