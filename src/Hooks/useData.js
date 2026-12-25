import { useEffect, useState } from 'react';

const useData = () => {
    const [loadData, setloadData] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);

    useEffect(() => {
        let cancelled = false;
        fetch('/fakedata/healthcaredb.json')
            .then(resp => {
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                return resp.json();
            })
            .then(data => { if (!cancelled) setloadData(data.services || []); })
            .catch(err => { if (!cancelled) setError(err); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, []);

    return [loadData, loading, error];
}

export default useData;
