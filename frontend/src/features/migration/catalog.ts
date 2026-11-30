import type { MigrationType } from "./types";

export interface MigrationKind {
  type: MigrationType;
  label: string;
  /** What one row is, for counts: "customer", "product"… */
  noun: string;
  plural: string;
  description: string;
  /** Types that must be imported first. */
  needs: MigrationType[];
  href?: string;
  permission?: string;
  /** Typical column names, shown so people know what to put in the file. */
  columns: string[];
}

export interface MigrationGroup {
  key: string;
  title: string;
  description: string;
  kinds: MigrationKind[];
}

export const MIGRATION_GROUPS: MigrationGroup[] = [
  {
    key: "masters",
    title: "Start with your lists",
    description: "Customers, suppliers and items. Everything else refers to them.",
    kinds: [
      { type: "CUSTOMERS", label: "Customers", noun: "customer", plural: "customers", needs: [], href: "/customers",
        description: "Party list from Tally (Sundry Debtors), Busy, Vyapar or Excel. Codes are added for you.",
        columns: ["Name", "GSTIN", "Mobile", "E-mail", "Address", "City", "State", "PIN"] },
      { type: "SUPPLIERS", label: "Suppliers", noun: "supplier", plural: "suppliers", needs: [], href: "/suppliers",
        description: "Party list from Tally (Sundry Creditors) or Excel. Codes are added for you.",
        columns: ["Name", "GSTIN", "Phone", "E-mail", "Address", "City", "State"] },
      { type: "PRODUCTS", label: "Products", noun: "product", plural: "products", needs: [], href: "/products",
        description: "Item list or price list, with HSN, unit, purchase and sale rate. Categories are created as needed.",
        columns: ["Item code", "Item name", "Group", "Unit", "HSN", "Purchase rate", "Sale rate"] },
      { type: "WAREHOUSES", label: "Warehouses", noun: "warehouse", plural: "warehouses", needs: [], href: "/warehouses",
        description: "Godowns, stores or factory locations.",
        columns: ["Code", "Name", "City", "State"] },
      { type: "CATEGORIES", label: "Categories", noun: "category", plural: "categories", needs: [], href: "/settings/categories",
        description: "Optional. Product imports create categories from the Group column.",
        columns: ["Category name", "Description"] },
      { type: "EMPLOYEES", label: "Employees", noun: "employee", plural: "employees", needs: [], href: "/workforce/employees", permission: "payroll.manage",
        description: "Staff with joining date and pay. Needs payroll access.",
        columns: ["Code", "Name", "Joining date", "Basis", "Rate"] },
    ],
  },
  {
    key: "opening",
    title: "Then your opening stock",
    description: "What is in each warehouse on the day you start.",
    kinds: [
      { type: "INVENTORY", label: "Opening stock", noun: "stock line", plural: "stock lines", needs: ["PRODUCTS", "WAREHOUSES"], href: "/inventory",
        description: "Quantity of each item in each warehouse.",
        columns: ["Item code", "Warehouse code", "Quantity"] },
    ],
  },
  {
    key: "history",
    title: "Past transactions (optional)",
    description: "Only if you want old orders and documents inside NexEase.",
    kinds: [
      { type: "SALES_ORDERS", label: "Sales orders", noun: "order line", plural: "order lines", needs: ["CUSTOMERS", "PRODUCTS", "WAREHOUSES"], href: "/sales-orders",
        description: "One row per item line.", columns: ["SO number", "Customer code", "Warehouse code", "Date", "Item code", "Quantity", "Rate"] },
      { type: "SALES_INVOICES", label: "Sales invoices", noun: "invoice", plural: "invoices", needs: ["SALES_ORDERS"], href: "/invoices",
        description: "Invoices for fulfilled sales orders.", columns: ["Invoice number", "SO number", "Invoice date", "Due date"] },
      { type: "CUSTOMER_PAYMENTS", label: "Customer payments", noun: "payment", plural: "payments", needs: ["SALES_INVOICES"], href: "/customer-payments",
        description: "Receipts against issued invoices. Name the bank account as it is in Banking.",
        columns: ["Invoice number", "Amount", "Mode", "Bank account", "Date", "Reference / UTR"] },
      { type: "PURCHASE_ORDERS", label: "Purchase orders", noun: "order line", plural: "order lines", needs: ["SUPPLIERS", "PRODUCTS"], href: "/purchase-orders",
        description: "One row per item line.", columns: ["PO number", "Supplier code", "Date", "Item code", "Quantity", "Rate"] },
      { type: "GOODS_RECEIPTS", label: "Goods receipts", noun: "receipt line", plural: "receipt lines", needs: ["PURCHASE_ORDERS", "WAREHOUSES"], href: "/goods-receipts",
        description: "Goods received against purchase orders.", columns: ["PO number", "Warehouse code", "Item code", "Quantity received"] },
      { type: "VENDOR_BILLS", label: "Supplier bills", noun: "bill", plural: "bills", needs: ["GOODS_RECEIPTS"], href: "/vendor-bills",
        description: "Bills for fully received purchase orders.", columns: ["PO number", "Supplier invoice number", "Bill date", "Due date"] },
      { type: "SUPPLIER_PAYMENTS", label: "Supplier payments", noun: "payment", plural: "payments", needs: ["VENDOR_BILLS"], href: "/payments",
        description: "Payments against posted bills. Name the bank account as it is in Banking.",
        columns: ["Bill number", "Amount", "Mode", "Bank account", "Date", "Reference / UTR"] },
    ],
  },
];

export const MIGRATION_KINDS: MigrationKind[] = MIGRATION_GROUPS.flatMap((g) => g.kinds);

export function kindOf(type: MigrationType): MigrationKind {
  return MIGRATION_KINDS.find((k) => k.type === type) ?? MIGRATION_KINDS[0];
}

export function plural(count: number, kind: MigrationKind) {
  return `${count.toLocaleString("en-IN")} ${count === 1 ? kind.noun : kind.plural}`;
}
