router.use(requireAuth);
router.get('/copy/:id', getCopyTrade);
router.post('/subscriptions', subscribe);
