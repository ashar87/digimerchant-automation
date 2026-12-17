import { inboxPage, dismissCheck, restoreCheck } from './views/inbox.js';
import { ordersPage, createOrder, orderPage, editInvoicePage, saveInvoice, deleteInvoice, deleteOrder, editOrder, removeWriteOff, markReviewed, addWriteOff } from './views/orders.js';
import { paymentsPage, paymentForm, savePayment, deletePayment } from './views/payments.js';
import { shipmentsPage, shipmentForm, saveShipment, deleteShipment, ignoreShipmentForm } from './views/shipments.js';
import { costsPage, batchPage } from './views/costs.js';
import { productsPage, productPage, saveProduct, deleteProduct } from './views/products.js';
import { billsPage, billPage, saveBill, deleteBill, uploadBill, billDraftPage, billDraftFile, saveBillDraft, discardBillDraft } from './views/bills.js';
import { sellerboardPage, sellerboardXlsx, uploadSellerboardCatalog, sellerboardDone, sellerboardKeep } from './views/sellerboard.js';
import { anniePage } from './views/annie.js';
import { settingsPage, saveSettings, saveSuppliers } from './views/settings.js';
import { runAmazonSync, replyToCard, messagesPage } from './views/amazon.js';
import { wisePage, fetchWise, ignoreTransfer, lookupRate } from './views/wise.js';
import { boardPage, newTaskPage, taskPage, saveTaskForm, moveTask, deleteTaskPage, deleteTaskForm } from './views/tasks.js';
import { rankingsPage, rankingPage, addRankKeywords, toggleRankKeyword, deleteRankKeyword, rankShot } from './views/rankings.js';
import { usagePage } from './views/usage.js';
import { uploadFiles, fileView, removeFilePage, removeFile, invoiceFile } from './views/files.js';
import { invoicesPage, uploadInvoice, draftPage, saveDraft, discardDraft, draftFile } from './views/invoices.js';

const SEG = '([^/]+)';
const r = (method, path, handler) => ({ method, pattern: new RegExp(`^${path.replace(/:seg/g, SEG)}/?$`), handler });

export const routes = [
  r('GET', '/', inboxPage),
  r('POST', '/inbox/dismiss', dismissCheck),
  r('POST', '/inbox/restore', restoreCheck),
  r('GET', '/tasks', boardPage),
  r('GET', '/tasks/new', newTaskPage),
  r('POST', '/tasks', saveTaskForm),
  r('POST', '/tasks/:seg/move', moveTask),
  r('GET', '/tasks/:seg/delete', deleteTaskPage),
  r('POST', '/tasks/:seg/delete', deleteTaskForm),
  r('GET', '/tasks/:seg', taskPage),
  r('POST', '/tasks/:seg', saveTaskForm),

  r('GET', '/orders', ordersPage),
  r('POST', '/orders', createOrder),
  r('GET', '/orders/:seg', orderPage),
  r('POST', '/orders/:seg/review', markReviewed),
  r('POST', '/orders/:seg/delete', deleteOrder),
  r('POST', '/orders/:seg/edit', editOrder),
  r('POST', '/orders/:seg/write-offs/:seg/delete', removeWriteOff),
  r('POST', '/orders/:seg/write-offs', addWriteOff),
  r('POST', '/orders/:seg/invoices', saveInvoice),
  r('GET', '/orders/:seg/invoices/:seg/file', invoiceFile),
  r('GET', '/orders/:seg/invoices/:seg', editInvoicePage),
  r('POST', '/orders/:seg/invoices/:seg/delete', deleteInvoice),
  r('POST', '/orders/:seg/invoices/:seg', saveInvoice),

  r('POST', '/files', uploadFiles),
  r('GET', '/files/:seg', fileView),
  r('GET', '/files/:seg/remove', removeFilePage),
  r('POST', '/files/:seg/remove', removeFile),

  r('GET', '/invoices', invoicesPage),
  r('POST', '/invoices/upload', uploadInvoice),
  r('GET', '/invoices/drafts/:seg', draftPage),
  r('GET', '/invoices/drafts/:seg/file', draftFile),
  r('POST', '/invoices/drafts/:seg/save', saveDraft),
  r('POST', '/invoices/drafts/:seg/discard', discardDraft),

  r('GET', '/payments', paymentsPage),
  r('GET', '/payments/new', paymentForm),
  r('POST', '/payments', savePayment),
  r('POST', '/payments/:seg/delete', deletePayment),
  r('POST', '/payments/:seg/qb-rate', lookupRate),
  r('GET', '/wise', wisePage),
  r('POST', '/wise/fetch', fetchWise),
  r('POST', '/wise/:seg/ignore', ignoreTransfer),
  r('GET', '/payments/:seg', paymentForm),
  r('POST', '/payments/:seg', savePayment),

  r('GET', '/shipments', shipmentsPage),
  r('GET', '/shipments/new', shipmentForm),
  r('POST', '/shipments', saveShipment),
  r('POST', '/shipments/:seg/delete', deleteShipment),
  r('POST', '/shipments/:seg/ignore', ignoreShipmentForm),
  r('GET', '/shipments/:seg', shipmentForm),
  r('POST', '/shipments/:seg', saveShipment),

  r('GET', '/bills', billsPage),
  r('GET', '/bills/new', billPage),
  r('POST', '/bills/upload', uploadBill),
  r('GET', '/bills/drafts/:seg', billDraftPage),
  r('GET', '/bills/drafts/:seg/file', billDraftFile),
  r('POST', '/bills/drafts/:seg/save', saveBillDraft),
  r('POST', '/bills/drafts/:seg/discard', discardBillDraft),
  r('POST', '/bills', saveBill),
  r('POST', '/bills/:seg/delete', deleteBill),
  r('GET', '/bills/:seg', billPage),
  r('POST', '/bills/:seg', saveBill),

  r('GET', '/sellerboard', sellerboardPage),
  r('GET', '/sellerboard\\.xlsx', sellerboardXlsx),
  r('POST', '/sellerboard/catalog', uploadSellerboardCatalog),
  r('POST', '/sellerboard/done', sellerboardDone),
  r('POST', '/sellerboard/keep', sellerboardKeep),

  r('GET', '/costs', costsPage),
  r('GET', '/costs/:seg/:seg', batchPage),

  r('GET', '/rankings', rankingsPage),
  r('POST', '/rankings', addRankKeywords),
  r('GET', '/rankings/shots/:seg', rankShot),
  r('GET', '/rankings/:seg', rankingPage),
  r('POST', '/rankings/:seg/active', toggleRankKeyword),
  r('POST', '/rankings/:seg/delete', deleteRankKeyword),

  r('GET', '/products', productsPage),
  r('POST', '/products', saveProduct),
  r('POST', '/products/:seg/delete', deleteProduct),
  r('GET', '/products/:seg', productPage),
  r('POST', '/products/:seg', saveProduct),

  r('POST', '/amazon/sync', runAmazonSync),
  r('POST', '/cards/:seg/reply', replyToCard),
  r('GET', '/messages', messagesPage),

  r('GET', '/annie', anniePage),
  r('GET', '/usage', usagePage),
  r('GET', '/settings', settingsPage),
  r('POST', '/settings', saveSettings),
  r('POST', '/settings/suppliers', saveSuppliers),
];
