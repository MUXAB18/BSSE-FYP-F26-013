import { useLocalSearchParams } from 'expo-router';

import { OrderDetail } from '@/features/orders-views';

export default function Detail() { const { id } = useLocalSearchParams<{ id: string }>(); return <OrderDetail path={`/v1/mobile/orders/${id}`} />; }
