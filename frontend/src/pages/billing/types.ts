export type BillStatus =
  | 'pending'
  | 'partially_paid'
  | 'fully_paid'
  | 'overdue'
  | 'cancelled'
  | 'refunded';

export type PaymentMethod = 'cash' | 'upi' | 'card' | 'bank_transfer' | 'cheque' | 'other';

export type AttachmentType =
  | 'bill_image'
  | 'scanned_invoice'
  | 'payment_receipt'
  | 'upi_screenshot'
  | 'bank_proof'
  | 'cheque_image'
  | 'document';

export interface BillListItem {
  id: number;
  billNumber: string;
  billDate: string;
  dueDate: string;
  customerId: number | null;
  customerName: string;
  customerPhone: string | null;
  customerDetails: string | null;
  locationId: number;
  locationCode: string;
  locationName: string;
  departmentId: number | null;
  departmentName: string | null;
  employeeId: number | null;
  employeeName: string | null;
  employeeCode: string | null;
  subtotal: number;
  discountAmount: number;
  taxRate: number;
  taxAmount: number;
  grandTotal: number;
  paidAmount: number;
  pendingAmount: number;
  status: BillStatus;
  lastPaymentDate: string | null;
  notes: string | null;
  attachmentCount: number;
  paymentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface BillLineItem {
  id?: number;
  itemOrder?: number;
  description: string;
  quantity: number;
  unitPrice: number;
  discountAmount: number;
  taxRate: number;
  taxAmount?: number;
  lineTotal?: number;
}

export interface BillPayment {
  id: number;
  paymentNumber: string;
  amount: number;
  paymentDate: string;
  paymentMethod: PaymentMethod;
  referenceNumber: string | null;
  remarks: string | null;
  verificationStatus: 'recorded' | 'verified' | 'reversed' | 'refunded';
  recordedBy: number;
  recordedByName: string | null;
  verifiedBy: number | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  createdAt: string;
}

export interface BillAttachment {
  id: number;
  billId: number;
  paymentId: number | null;
  fileId: number;
  attachmentType: AttachmentType;
  caption: string | null;
  fileName: string;
  mimeType: string;
  fileSize: number;
  uploadedByName: string | null;
  createdAt: string;
  url: string;
  downloadUrl: string;
}

export interface BillActivityLog {
  id: number;
  action: string;
  summary: string;
  details: unknown;
  actorName: string | null;
  createdAt: string;
}

export interface BillingPermissions {
  /** Works with bills. Everybody else only sees the list of pending bills. */
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canPay: boolean;
  canVerify: boolean;
  canCancel: boolean;
  canRefund: boolean;
  canExport: boolean;
  canDeleteAttachment: boolean;
}

export const BILL_STATUS_LABEL: Record<BillStatus, string> = {
  pending: 'Pending',
  partially_paid: 'Partially Paid',
  fully_paid: 'Fully Paid',
  overdue: 'Overdue',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
};

export const BILL_STATUS_TONE: Record<BillStatus, 'neutral' | 'warning' | 'success' | 'danger' | 'brand'> = {
  pending: 'warning',
  partially_paid: 'brand',
  fully_paid: 'success',
  overdue: 'danger',
  cancelled: 'neutral',
  refunded: 'neutral',
};

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Credit / Debit Card',
  bank_transfer: 'Bank Transfer',
  cheque: 'Cheque',
  other: 'Other',
};

export const ATTACHMENT_TYPE_LABEL: Record<AttachmentType, string> = {
  bill_image: 'Bill Image',
  scanned_invoice: 'Scanned Invoice',
  payment_receipt: 'Payment Receipt',
  upi_screenshot: 'UPI Screenshot',
  bank_proof: 'Bank Transfer Proof',
  cheque_image: 'Cheque Image',
  document: 'Supporting Document',
};

export function formatINR(value: number | string | null | undefined): string {
  const num = Number(value ?? 0);
  return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
