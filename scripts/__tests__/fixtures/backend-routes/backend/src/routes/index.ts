import authRoutes from './auth.routes';
import tradeRoutes from './trade.routes';
import leaderboardRoutes from './leaderboard.routes';

router.use('/auth', authRoutes);
router.use('/trade', tradeRoutes);
router.use('/', leaderboardRoutes);
if (config.TELEMETRY) router.use('/telemetry', authRoutes);
