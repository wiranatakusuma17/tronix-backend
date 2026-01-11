const admin = require('firebase-admin');
const midtransClient = require('midtrans-client');

// Initialize Firebase Admin (hanya sekali)
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    }),
    databaseURL: `https://${process.env.FIREBASE_PROJECT_ID}-default-rtdb.firebaseio.com`,
  });
}

const db = admin.database();

// Initialize Midtrans Snap
const snap = new midtransClient.Snap({
  isProduction: process.env.MIDTRANS_IS_PRODUCTION === 'true',
  serverKey: process.env.MIDTRANS_SERVER_KEY,
  clientKey: process.env.MIDTRANS_CLIENT_KEY,
});

module.exports = async (req, res) => {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { user_id, order, payment_method } = req.body;

    // Validasi input
    if (!user_id || !order || !payment_method) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Generate order ID
    const orderNumber = `ORD-${Date.now()}`;
    const now = Date.now();
    const expiredAt = now + 24 * 60 * 60 * 1000; // 24 jam

    // Map payment method ke Midtrans
    const paymentType = payment_method.includes('va') 
      ? 'bank_transfer' 
      : payment_method === 'gopay' 
      ? 'gopay' 
      : 'bank_transfer';

    let bankTransfer = {};
    if (payment_method === 'bca_va') {
      bankTransfer = { bank: 'bca' };
    } else if (payment_method === 'bni_va') {
      bankTransfer = { bank: 'bni' };
    }

    // Prepare Midtrans transaction parameter
    const parameter = {
      transaction_details: {
        order_id: orderNumber,
        gross_amount: order.summary.grand_total,
      },
      item_details: order.items.map(item => ({
        id: item.productId,
        price: item.price,
        quantity: item.qty,
        name: item.name,
      })),
      customer_details: {
        first_name: order.address.nama,
        phone: order.address.phone,
        shipping_address: {
          address: order.address.alamat,
          city: order.address.kota,
        },
      },
      enabled_payments: [payment_method],
    };

    // Tambahkan bank_transfer jika VA
    if (paymentType === 'bank_transfer') {
      parameter.bank_transfer = bankTransfer;
    }

    console.log('Midtrans Parameter:', JSON.stringify(parameter, null, 2));

    // Create transaction ke Midtrans
    const transaction = await snap.createTransaction(parameter);

    console.log('Midtrans Response:', transaction);

    // Prepare order data untuk Firebase
    const orderData = {
      userId: user_id,
      orderNumber,
      status: 'pending',
      createdAt: now,
      expiredAt,
      
      items: order.items.reduce((acc, item) => {
        acc[`item_${item.productId}`] = {
          id: item.productId,
          name: item.name,
          price: item.price,
          qty: item.qty,
          image: item.image,
          subtotal: item.subtotal,
        };
        return acc;
      }, {}),
      
      shipping: order.shipping,
      address: order.address,
      
      payment: {
        method: payment_method,
        transactionStatus: 'pending',
        token: transaction.token,
        redirectUrl: transaction.redirect_url,
      },
      
      summary: order.summary,
    };

    // Save ke Firebase RTDB
    const orderRef = db.ref(`orders/${orderNumber}`);
    await orderRef.set(orderData);

    console.log('Order saved to Firebase:', orderNumber);

    // Return response
    return res.status(200).json({
      success: true,
      orderNumber,
      token: transaction.token,
      redirectUrl: transaction.redirect_url,
    });

  } catch (error) {
    console.error('Error creating transaction:', error);
    return res.status(500).json({
      error: 'Failed to create transaction',
      message: error.message,
    });
  }
};