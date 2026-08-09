import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js/+esm';

// 1. CONFIGURATION SUPABASE (Remplace par tes vraies clés)
const SUPABASE_URL = 'https://eyqqslojvhwbamkmbmee.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_48ld-B0dGveEDZD9NTXdLg_OyHzkrQa';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const LOCAL_KEYS = {
  wishlist: 'iq_wishlist',
  recent:   'iq_recent',
  admin:    'iq_admin_auth'
};

const STORAGE_BUCKET = 'products'; // Remplace par le nom de ton bucket Supabase

async function getPublicStorageUrl(path) {
  const { data, error } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(path);
  if (error) {
    console.error('Erreur getPublicUrl:', error);
    return null;
  }
  return data.publicUrl;
}

/* ============================================================
   L'objet DB : Fait le pont avec Supabase pour les données, 
   et utilise localStorage pour les préférences (favoris, récents)
   ============================================================ */
export const DB = {
  // --- PRODUITS ---
  async getProducts() {
    const { data, error } = await supabase.from('products').select('*');
    if (error) {
      console.error('Erreur lors de la récupération des produits depuis Supabase:', error);
      return [];
    }
    return Array.isArray(data) ? data : [];
  },

  async getProduct(id) {
    const { data, error } = await supabase.from('products').select('*').eq('id', id).single();
    if (error) {
      console.error(`Erreur lors de la récupération du produit ${id} depuis Supabase:`, error);
      return null;
    }
    return data;
  },

  async uploadProductImage(file) {
    const fileExt = file.name.split('.').pop().toLowerCase();
    const fileName = `product-${Date.now()}-${Math.random().toString(36).slice(2)}.${fileExt}`;
    const filePath = `products/${fileName}`;
    const { data, error } = await supabase.storage.from(STORAGE_BUCKET).upload(filePath, file, {
      cacheControl: '3600',
      upsert: false
    });
    if (error) {
      console.error('Erreur upload image dans le bucket:', error);
      return null;
    }
    return await getPublicStorageUrl(data.path);
  },

  async addProduct(p) {
    // Supabase génèrera l'ID automatiquement
    const { data, error } = await supabase.from('products').insert([p]).select();
    if (error) { console.error(error); return false; }
    return data[0];
  },

  async updateProduct(id, patch) {
    const { data, error } = await supabase.from('products').update(patch).eq('id', id).select();
    if (error) { console.error(error); return false; }
    return true;
  },

  async deleteProduct(id) {
    const { error } = await supabase.from('products').delete().eq('id', id);
    if (error) { console.error(error); return false; }
    return true;
  },

  // --- FAVORIS & RÉCENTS (Restent en localStorage) ---
  getWishlist() { 
    return JSON.parse(localStorage.getItem(LOCAL_KEYS.wishlist)) || []; 
  },
  toggleWishlist(id) {
    let list = this.getWishlist();
    if (list.includes(id)) list = list.filter(x => x !== id); else list.push(id);
    localStorage.setItem(LOCAL_KEYS.wishlist, JSON.stringify(list));
    return list.includes(id);
  },
  pushRecent(id) {
    let list = this.getRecent().filter(x => x !== id);
    list.unshift(id);
    localStorage.setItem(LOCAL_KEYS.recent, JSON.stringify(list.slice(0, 8)));
  },
  getRecent() { 
    return JSON.parse(localStorage.getItem(LOCAL_KEYS.recent)) || []; 
  },

  // --- COMMANDES ---
  async logOrder(entry) {
    const { data, error } = await supabase.from('orders').insert([{ status: 'Nouvelle', ...entry }]).select();
    if (error) { console.error(error); return false; }
    return data[0];
  },
  async getOrders() {
    const { data, error } = await supabase.from('orders').select('*').order('created_at', { ascending: false });
    if (error) { console.error(error); return []; }
    return data;
  },
  async deleteOrder(id) {
    const { error } = await supabase.from('orders').delete().eq('id', id);
    if (error) { console.error(error); return false; }
    return true;
  },
async updateOrderStatus(orderId, newStatus) {
  // 1. Récupérer la commande actuelle
  const { data: order, error: fetchErr } = await supabase
    .from('orders')
    .select('*')
    .eq('id', orderId)
    .single();

  if (fetchErr || !order) {
    console.error("Erreur lors de la récupération de la commande :", fetchErr);
    return false;
  }

  const oldStatus = order.status;

  // Si le statut est identique, pas besoin d'exécuter de requêtes
  if (oldStatus === newStatus) return true;

  // 2. Mettre à jour le statut de la commande
  const { error: updateErr } = await supabase
    .from('orders')
    .update({ status: newStatus })
    .eq('id', orderId);

  if (updateErr) {
    console.error("Erreur lors de la mise à jour du statut :", updateErr);
    return false;
  }

  // 3. Cas : Validation de la commande (Déduction du stock)
  if (newStatus === 'Confirmée' && !['Confirmée', 'Expédiée', 'Livrée'].includes(oldStatus)) {
    if (order.items && Array.isArray(order.items)) {
      for (const item of order.items) {
        const productId = item.productId || item.id;
        const qtyToDeduct = item.quantity || 1;

        const { data: product } = await supabase
          .from('products')
          .select('stock')
          .eq('id', productId)
          .single();

        if (product) {
          const newStock = Math.max(0, (product.stock || 0) - qtyToDeduct);
          await supabase
            .from('products')
            .update({ stock: newStock })
            .eq('id', productId);
        }
      }
    }
  }

  // 4. Cas : Annulation d'une commande confirmée/expédiée (Réapprovisionnement)
  if (newStatus === 'Annulée' && ['Confirmée', 'Expédiée'].includes(oldStatus)) {
    if (order.items && Array.isArray(order.items)) {
      for (const item of order.items) {
        const productId = item.productId || item.id;
        const qtyToAdd = item.quantity || 1;

        const { data: product } = await supabase
          .from('products')
          .select('stock')
          .eq('id', productId)
          .single();

        if (product) {
          const newStock = (product.stock || 0) + qtyToAdd;
          await supabase
            .from('products')
            .update({ stock: newStock })
            .eq('id', productId);
        }
      }
    }
  }

  return true;
},
 

  // --- LIVRAISON ---
  async getShippingRates() {
    const { data, error } = await supabase.from('shipping_rates').select('*');
    if (error) { console.error(error); return []; }
    // Transforme le tableau reçu en objet comme l'ancien code { "Alger": {rate_home: 400, rate_desk: 200}, ... }
    const ratesObj = {};
    data.forEach(rate => {
      ratesObj[rate.wilaya] = rate;
    });
    return ratesObj;
  },
  async saveShippingRates(ratesArray) {
    // L'idéal pour l'admin est de faire un upsert (mise à jour si existe, sinon insert)
    const { error } = await supabase.from('shipping_rates').upsert(ratesArray);
    if (error) { console.error(error); return false; }
    return true;
  },

  // --- ADMIN ---
  isAdmin() { return sessionStorage.getItem(LOCAL_KEYS.admin) === 'true'; },
  setAdmin(v) { v ? sessionStorage.setItem(LOCAL_KEYS.admin, 'true') : sessionStorage.removeItem(LOCAL_KEYS.admin); }
};

/* ============================================================
   CONSTANTES ET UTILITAIRES EXPORTÉS
   ============================================================ */
export const CATEGORY_LABELS = {
  pro: 'iPad Pro', air: 'iPad Air', mini: 'iPad Mini', classic: 'iPad Classique', accessories: 'Accessoires'
};

export const WHATSAPP_NUMBER = '213551583284';

export const WILAYAS = [
  "Adrar","Chlef","Laghouat","Oum El Bouaghi","Batna","Béjaïa","Biskra","Béchar","Blida","Bouira",
  "Tamanrasset","Tébessa","Tlemcen","Tiaret","Tizi Ouzou","Alger","Djelfa","Jijel","Sétif","Saïda",
  "Skikda","Sidi Bel Abbès","Annaba","Guelma","Constantine","Médéa","Mostaganem","M'Sila","Mascara","Ouargla",
  "Oran","El Bayadh","Illizi","Bordj Bou Arréridj","Boumerdès","El Tarf","Tindouf","Tissemsilt","El Oued","Khenchela",
  "Souk Ahras","Tipaza","Mila","Aïn Defla","Naâma","Aïn Témouchent","Ghardaïa","Relizane","Timimoun","Bordj Badji Mokhtar",
  "Ouled Djellal","Béni Abbès","In Salah","In Guezzam","Touggourt","Djanet","El M'Ghair","El Meniaa"
];

export function formatDZD(n) {
  return new Intl.NumberFormat('fr-FR').format(n) + ' DA';
}

export function waLink(productName) {
  const msg = `Bonjour 👋\nJe suis intéressé(e) par :\n${productName}\nPouvez-vous me donner plus d'informations ?`;
  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(msg)}`;
}